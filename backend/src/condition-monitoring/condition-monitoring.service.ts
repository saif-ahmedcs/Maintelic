import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AssetHistoryService } from '../asset-history/asset-history.service';
import { AuditService } from '../audit/audit.service';
import { Asset, AssetStatus } from '../assets/entities/asset.entity';
import { NotificationType } from '../notifications/entities/notification.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { AiInsightsService } from '../ai-insights/ai-insights.service';
import type { HotTemperatureContext } from '../ai-insights/diagnostic-context';
import { TelemetryReading } from '../telemetry/entities/telemetry-reading.entity';
import {
  WorkOrder,
  WorkOrderPriority,
  WorkOrderSource,
  WorkOrderStatus,
} from '../work-orders/entities/work-order.entity';
import { ACTIVE_WORK_ORDER_STATUSES } from '../work-orders/work-order-lifecycle';
import {
  CONSECUTIVE_HOT_READINGS_REQUIRED,
  HOT_TEMPERATURE_THRESHOLD_C,
  tripsHotTemperatureRule,
} from './hot-temperature.rule';

export { ACTIVE_WORK_ORDER_STATUSES };

const AUTO_SOURCE = 'auto:condition-monitoring';

@Injectable()
export class ConditionMonitoringService {
  private readonly logger = new Logger(ConditionMonitoringService.name);

  constructor(
    @InjectRepository(TelemetryReading)
    private readonly readingRepo: Repository<TelemetryReading>,
    @InjectRepository(WorkOrder)
    private readonly workOrderRepo: Repository<WorkOrder>,
    private readonly dataSource: DataSource,
    private readonly auditService: AuditService,
    private readonly assetHistoryService: AssetHistoryService,
    private readonly notificationsService: NotificationsService,
    private readonly aiInsightsService: AiInsightsService,
  ) {}

  async evaluateAsset(assetId: string): Promise<void> {
    const current = await this.dataSource.manager.findOne(Asset, {
      where: { id: assetId },
      select: { id: true, status: true },
    });
    if (current?.status === AssetStatus.DECOMMISSIONED) {
      return;
    }

    const recent = await this.readingRepo.find({
      where: { assetId },
      order: { recordedAt: 'DESC', ingestedAt: 'DESC', id: 'DESC' },
      take: CONSECUTIVE_HOT_READINGS_REQUIRED,
    });

    if (!tripsHotTemperatureRule(recent)) {
      return;
    }

    if (await this.shouldSuppressAlert(assetId, current)) {
      return;
    }

    const aiNote = await this.generateAiNote(assetId, recent);

    await this.dataSource.transaction((manager) =>
      this.raiseCriticalAlert(manager, assetId, aiNote),
    );
  }

  private async shouldSuppressAlert(
    assetId: string,
    current: Asset | null,
  ): Promise<boolean> {
    const [hasActiveAutoWorkOrder, hasActiveNotification] = await Promise.all([
      this.workOrderRepo.exists({
        where: {
          assetId,
          source: WorkOrderSource.AUTO,
          status: In(ACTIVE_WORK_ORDER_STATUSES),
        },
      }),
      this.notificationsService.hasActiveNotification(
        NotificationType.CRITICAL_ASSET,
        'Asset',
        assetId,
      ),
    ]);
    if (hasActiveAutoWorkOrder) {
      return true;
    }

    const notificationIsStale =
      hasActiveNotification &&
      !!current &&
      current.status !== AssetStatus.CRITICAL;
    return hasActiveNotification && !notificationIsStale;
  }

  private async generateAiNote(
    assetId: string,
    recent: TelemetryReading[],
  ): Promise<string | null> {
    const assetForContext = await this.dataSource.manager.findOne(Asset, {
      where: { id: assetId },
      relations: { assetType: true },
    });
    if (!assetForContext) {
      return null;
    }

    return this.aiInsightsService.generate(
      this.buildDiagnosticContext(assetForContext, recent),
    );
  }

  private buildDiagnosticContext(
    asset: Asset,
    recent: TelemetryReading[],
  ): HotTemperatureContext {
    return {
      kind: 'HOT_TEMPERATURE',
      asset: {
        tag: asset.tag,
        typeName: asset.assetType?.name ?? null,
        criticality: asset.criticality,
      },
      thresholdC: HOT_TEMPERATURE_THRESHOLD_C,
      readings: recent.map((reading) => ({
        temperature: reading.temperature,
        vibration: reading.vibration,
        pressure: reading.pressure,
        recordedAt: reading.recordedAt,
      })),
    };
  }

  private async raiseCriticalAlert(
    manager: EntityManager,
    assetId: string,
    aiNote: string | null,
  ): Promise<void> {
    const asset = await manager.findOne(Asset, {
      where: { id: assetId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!asset) {
      this.logger.warn(
        `Condition monitoring: asset ${assetId} no longer exists, skipping`,
      );
      return;
    }
    if (asset.status === AssetStatus.DECOMMISSIONED) {
      this.logger.warn(
        `Condition monitoring: asset ${assetId} was decommissioned, skipping`,
      );
      return;
    }

    const stillActive = await this.notificationsService.hasActiveNotification(
      NotificationType.CRITICAL_ASSET,
      'Asset',
      assetId,
      manager,
    );
    if (stillActive) {
      if (asset.status === AssetStatus.CRITICAL) {
        return;
      }
      await this.notificationsService.resolveActive(
        manager,
        NotificationType.CRITICAL_ASSET,
        'Asset',
        assetId,
      );
    }

    const savedAsset = await this.markAssetCritical(manager, asset);
    const savedWorkOrder = await this.openAutoWorkOrder(
      manager,
      savedAsset,
      aiNote,
    );
    await this.recordCriticalNotification(manager, savedAsset, aiNote);

    this.logger.warn(
      `Condition monitoring: asset ${savedAsset.tag} (${savedAsset.id}) marked CRITICAL, work order ${savedWorkOrder.id} opened`,
    );
  }

  private async markAssetCritical(
    manager: EntityManager,
    asset: Asset,
  ): Promise<Asset> {
    const statusBefore = asset.status;
    asset.status = AssetStatus.CRITICAL;
    const savedAsset = await manager.save(asset);

    await this.auditService.record(manager, {
      actorUserId: null,
      entityType: 'Asset',
      entityId: savedAsset.id,
      action: 'STATUS_CHANGE',
      before: { status: statusBefore },
      after: { status: savedAsset.status },
      source: AUTO_SOURCE,
    });

    await this.assetHistoryService.record(manager, {
      assetId: savedAsset.id,
      previousStatus: statusBefore,
      newStatus: savedAsset.status,
      changedByUserId: null,
      source: AUTO_SOURCE,
    });

    return savedAsset;
  }

  private async openAutoWorkOrder(
    manager: EntityManager,
    asset: Asset,
    aiNote: string | null,
  ): Promise<WorkOrder> {
    const description = `Auto-generated: asset ${asset.tag} recorded ${CONSECUTIVE_HOT_READINGS_REQUIRED} consecutive readings above ${HOT_TEMPERATURE_THRESHOLD_C}°C.`;

    const workOrder = manager.create(WorkOrder, {
      assetId: asset.id,
      maintenancePlanId: null,
      status: WorkOrderStatus.OPEN,
      source: WorkOrderSource.AUTO,
      priority: WorkOrderPriority.CRITICAL,
      description,
      aiNote,
    });
    const savedWorkOrder = await manager.save(workOrder);

    await this.auditService.record(manager, {
      actorUserId: null,
      entityType: 'WorkOrder',
      entityId: savedWorkOrder.id,
      action: 'AUTO_CREATE',
      before: null,
      after: {
        assetId: savedWorkOrder.assetId,
        status: savedWorkOrder.status,
        source: savedWorkOrder.source,
        priority: savedWorkOrder.priority,
      },
      source: AUTO_SOURCE,
    });

    return savedWorkOrder;
  }

  private async recordCriticalNotification(
    manager: EntityManager,
    asset: Asset,
    aiNote: string | null,
  ): Promise<void> {
    await this.notificationsService.record(manager, {
      type: NotificationType.CRITICAL_ASSET,
      relatedEntityType: 'Asset',
      relatedEntityId: asset.id,
      message: `Asset ${asset.tag} is CRITICAL: ${CONSECUTIVE_HOT_READINGS_REQUIRED} consecutive readings above ${HOT_TEMPERATURE_THRESHOLD_C}°C.`,
      aiNote,
    });
  }
}
