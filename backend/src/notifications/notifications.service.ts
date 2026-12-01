import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { RequestUser } from '../auth/interfaces/request-user.interface';
import { paginate, PaginatedResult } from '../common/pagination/paginate';
import { NotificationQueryDto } from './dto/notification-query.dto';
import {
  Notification,
  NotificationStatus,
  NotificationType,
} from './entities/notification.entity';

export interface RecordNotificationParams {
  type: NotificationType;
  relatedEntityType: string;
  relatedEntityId: string;
  message: string;
  aiNote?: string | null;
}

const SORTABLE_FIELDS = ['notification.createdAt', 'notification.status'];
const ACTIVE_NOTIFICATION_STATUSES = [
  NotificationStatus.UNREAD,
  NotificationStatus.ACKNOWLEDGED,
];

@Injectable()
export class NotificationsService {
  constructor(
    @InjectRepository(Notification)
    private readonly notificationRepo: Repository<Notification>,
    private readonly dataSource: DataSource,
    private readonly auditService: AuditService,
  ) {}

  private async lockNotification(
    manager: EntityManager,
    id: string,
  ): Promise<Notification> {
    const notification = await manager
      .createQueryBuilder(Notification, 'notification')
      .setLock('pessimistic_write')
      .where('notification.id = :id', { id })
      .getOne();

    if (!notification) {
      throw new NotFoundException(`Notification ${id} not found`);
    }
    return notification;
  }

  async record(
    manager: EntityManager,
    params: RecordNotificationParams,
  ): Promise<Notification> {
    const entry = manager.create(Notification, {
      type: params.type,
      relatedEntityType: params.relatedEntityType,
      relatedEntityId: params.relatedEntityId,
      message: params.message,
      aiNote: params.aiNote ?? null,
      status: NotificationStatus.UNREAD,
    });

    return manager.save(entry);
  }

  async hasActiveNotification(
    type: NotificationType,
    relatedEntityType: string,
    relatedEntityId: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const repo = manager
      ? manager.getRepository(Notification)
      : this.notificationRepo;
    const count = await repo.count({
      where: {
        type,
        relatedEntityType,
        relatedEntityId,
        status: In(ACTIVE_NOTIFICATION_STATUSES),
      },
    });
    return count > 0;
  }

  async resolveActive(
    manager: EntityManager,
    type: NotificationType,
    relatedEntityType: string,
    relatedEntityId: string,
  ): Promise<number> {
    const result = await manager.update(
      Notification,
      {
        type,
        relatedEntityType,
        relatedEntityId,
        status: In(ACTIVE_NOTIFICATION_STATUSES),
      },
      {
        status: NotificationStatus.RESOLVED,
        resolvedAt: new Date(),
        resolvedByUserId: null,
      },
    );
    return result.affected ?? 0;
  }

  async findAll(
    query: NotificationQueryDto,
  ): Promise<PaginatedResult<Notification>> {
    const qb = this.notificationRepo.createQueryBuilder('notification');
    if (query.type) {
      qb.andWhere('notification.type = :type', { type: query.type });
    }
    if (query.status) {
      qb.andWhere('notification.status = :status', { status: query.status });
    }
    if (query.relatedEntityId) {
      qb.andWhere('notification.relatedEntityId = :relatedEntityId', {
        relatedEntityId: query.relatedEntityId,
      });
    }
    return paginate(qb, query, {
      defaultSortBy: 'notification.createdAt',
      allowedSortFields: SORTABLE_FIELDS,
    });
  }

  async acknowledge(id: string, actor: RequestUser): Promise<Notification> {
    return this.dataSource.transaction(async (manager) => {
      const notification = await this.lockNotification(manager, id);
      if (notification.status === NotificationStatus.RESOLVED) {
        throw new ConflictException(
          'Cannot acknowledge a notification that is already resolved',
        );
      }

      const before = { status: notification.status };
      notification.status = NotificationStatus.ACKNOWLEDGED;
      const saved = await manager.save(notification);

      await this.auditService.record(manager, {
        actorUserId: actor.id,
        entityType: 'Notification',
        entityId: saved.id,
        action: 'ACKNOWLEDGE',
        before,
        after: { status: saved.status },
        source: 'manual',
      });

      return saved;
    });
  }

  async resolve(id: string, actor: RequestUser): Promise<Notification> {
    return this.dataSource.transaction(async (manager) => {
      const notification = await this.lockNotification(manager, id);
      if (notification.status === NotificationStatus.RESOLVED) {
        throw new ConflictException('Notification is already resolved');
      }

      const before = { status: notification.status };
      notification.status = NotificationStatus.RESOLVED;
      notification.resolvedAt = new Date();
      notification.resolvedByUserId = actor.id;
      const saved = await manager.save(notification);

      await this.auditService.record(manager, {
        actorUserId: actor.id,
        entityType: 'Notification',
        entityId: saved.id,
        action: 'RESOLVE',
        before,
        after: {
          status: saved.status,
          resolvedAt: saved.resolvedAt?.toISOString() ?? null,
          resolvedByUserId: saved.resolvedByUserId,
        },
        source: 'manual',
      });

      return saved;
    });
  }
}
