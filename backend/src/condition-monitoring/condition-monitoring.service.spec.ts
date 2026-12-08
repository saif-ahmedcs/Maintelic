import { Asset, AssetStatus } from '../assets/entities/asset.entity';
import {
  WorkOrder,
  WorkOrderPriority,
  WorkOrderSource,
  WorkOrderStatus,
} from '../work-orders/entities/work-order.entity';
import { ConditionMonitoringService } from './condition-monitoring.service';

describe('ConditionMonitoringService', () => {
  let service: ConditionMonitoringService;
  let readingRepo: { find: jest.Mock };
  let workOrderRepo: { exists: jest.Mock };
  let dataSource: { manager: { findOne: jest.Mock }; transaction: jest.Mock };
  let auditService: { record: jest.Mock };
  let assetHistoryService: { record: jest.Mock };
  let notificationsService: {
    record: jest.Mock;
    hasActiveNotification: jest.Mock;
    resolveActive: jest.Mock;
  };
  let aiInsightsService: { generate: jest.Mock };

  beforeEach(() => {
    readingRepo = { find: jest.fn(async () => []) };
    workOrderRepo = { exists: jest.fn(async () => false) };
    dataSource = {
      manager: { findOne: jest.fn() },
      transaction: jest.fn(),
    };
    auditService = { record: jest.fn() };
    assetHistoryService = { record: jest.fn() };
    notificationsService = {
      record: jest.fn(),
      hasActiveNotification: jest.fn(async () => false),
      resolveActive: jest.fn(async () => 1),
    };
    aiInsightsService = { generate: jest.fn() };

    service = new ConditionMonitoringService(
      readingRepo as any,
      workOrderRepo as any,
      dataSource as any,
      auditService as any,
      assetHistoryService as any,
      notificationsService as any,
      aiInsightsService as any,
    );
  });

  it('selects the most recent readings by recordedAt, with ingestedAt then id as tie-breakers', async () => {
    await service.evaluateAsset('asset-1');

    expect(readingRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { assetId: 'asset-1' },
        order: { recordedAt: 'DESC', ingestedAt: 'DESC', id: 'DESC' },
        take: 3,
      }),
    );
    // Key order matters: recordedAt must be the primary sort key.
    const callArgs = readingRepo.find.mock.calls[0][0];
    expect(Object.keys(callArgs.order)).toEqual([
      'recordedAt',
      'ingestedAt',
      'id',
    ]);
  });

  describe('readings inserted out of recorded order (e.g. after a Postgres outage)', () => {
    interface Row {
      id: string;
      temperature: number;
      recordedAt: Date;
      ingestedAt: Date;
    }

    /**
     * Makes readingRepo.find behave like the database: apply the requested
     * `order` (in key order) and `take` to rows listed in insertion order.
     */
    function seedRows(rows: Row[]) {
      readingRepo.find.mockImplementation(async (options: any) => {
        const keys = Object.keys(options.order) as Array<keyof Row>;
        const sorted = [...rows].sort((a, b) => {
          for (const key of keys) {
            const av = a[key] instanceof Date ? +a[key] : a[key];
            const bv = b[key] instanceof Date ? +b[key] : b[key];
            if (av === bv) continue;
            const cmp = av < bv ? -1 : 1;
            return options.order[key] === 'DESC' ? -cmp : cmp;
          }
          return 0;
        });
        return sorted.slice(0, options.take);
      });
    }

    // Rows are listed in INSERTION order; `t` is the recorded second.
    const rows = (...spec: Array<[number, number]>): Row[] =>
      spec.map(([temperature, t], i) => ({
        id: `r${i}`,
        temperature,
        recordedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, t)),
        ingestedAt: new Date(Date.UTC(2026, 0, 1, 1, 0, i)),
      }));

    it('does not raise an alert when no 3 consecutive hot readings were ever recorded', async () => {
      // Recorded order (88, 88, 50, 88, 88, 50): never 3 hot in a row.
      // The two cool readings were inserted first; the deferred hot ones were
      // inserted afterwards, so the 3 most recently *inserted* rows are all
      // hot even though the 3 newest *recorded* readings are 50, 88, 88.
      seedRows(
        rows(
          [50, 3], // t=3  cool
          [50, 6], // t=6  cool (newest)
          [88, 1], // t=1  hot, deferred
          [88, 2], // t=2  hot, deferred
          [88, 4], // t=4  hot, deferred
          [88, 5], // t=5  hot, deferred
        ),
      );

      await service.evaluateAsset('asset-1');

      expect(workOrderRepo.exists).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('does not raise an alert when the newest recorded reading is cool, even if 3 older hot readings arrive after it', async () => {
      seedRows(
        rows(
          [50, 10], // newest recorded, inserted first
          [90, 7], // older hot readings arrive late
          [90, 8],
          [90, 9],
        ),
      );

      await service.evaluateAsset('asset-1');

      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('still raises an alert for 3 genuinely consecutive hot readings that were inserted out of order', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.OPERATIONAL,
      });
      // Recorded order: 50, 90, 90, 90 (newest). Inserting by arrival would
      // pick the newest hot reading plus the old cool one and miss the alert.
      seedRows(
        rows(
          [90, 4], // newest, inserted first
          [50, 1], // older cool reading
          [90, 2], // hot, deferred
          [90, 3], // hot, deferred
        ),
      );

      await service.evaluateAsset('asset-1');

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });
  });

  it('does nothing further once the rule does not trip', async () => {
    readingRepo.find.mockResolvedValue([
      { temperature: 50 },
      { temperature: 50 },
      { temperature: 50 },
    ]);

    await service.evaluateAsset('asset-1');

    expect(workOrderRepo.exists).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('does not open a second work order/notification when an active auto work order already exists', async () => {
    readingRepo.find.mockResolvedValue([
      { temperature: 90 },
      { temperature: 90 },
      { temperature: 90 },
    ]);
    workOrderRepo.exists.mockResolvedValue(true);

    await service.evaluateAsset('asset-1');

    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('only an active AUTO work order suppresses: the check is scoped to source AUTO and active statuses', async () => {
    readingRepo.find.mockResolvedValue([
      { temperature: 90 },
      { temperature: 90 },
      { temperature: 90 },
    ]);
    workOrderRepo.exists.mockResolvedValue(true);

    await service.evaluateAsset('asset-1');

    expect(workOrderRepo.exists).toHaveBeenCalledWith({
      where: {
        assetId: 'asset-1',
        source: 'AUTO',
        status: expect.anything(),
      },
    });
    expect(notificationsService.hasActiveNotification).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  describe('DECOMMISSIONED assets', () => {
    const hot = [{ temperature: 90 }, { temperature: 90 }, { temperature: 90 }];

    it('skips evaluation entirely: no status change, work order, notification, history or AI call', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.DECOMMISSIONED,
      });
      readingRepo.find.mockResolvedValue(hot);

      await service.evaluateAsset('asset-1');

      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(workOrderRepo.exists).not.toHaveBeenCalled();
      expect(notificationsService.record).not.toHaveBeenCalled();
      expect(auditService.record).not.toHaveBeenCalled();
      expect(assetHistoryService.record).not.toHaveBeenCalled();
      expect(aiInsightsService.generate).not.toHaveBeenCalled();
    });

    it('re-checks under a row lock and aborts if the asset was decommissioned after the initial check', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.OPERATIONAL,
        tag: 'A-1',
      });
      readingRepo.find.mockResolvedValue(hot);
      const txAsset = { id: 'asset-1', status: AssetStatus.DECOMMISSIONED };
      const txManager = {
        findOne: jest.fn(async () => txAsset),
        save: jest.fn(),
        create: jest.fn(),
      };
      dataSource.transaction.mockImplementation((cb: any) => cb(txManager));

      await service.evaluateAsset('asset-1');

      expect(txManager.findOne).toHaveBeenCalledWith(
        Asset,
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
      expect(txAsset.status).toBe(AssetStatus.DECOMMISSIONED);
      expect(txManager.save).not.toHaveBeenCalled();
      expect(auditService.record).not.toHaveBeenCalled();
      expect(assetHistoryService.record).not.toHaveBeenCalled();
      expect(notificationsService.record).not.toHaveBeenCalled();
    });

    it('still marks a non-decommissioned asset CRITICAL and opens a work order + notification', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.OPERATIONAL,
        tag: 'A-1',
      });
      readingRepo.find.mockResolvedValue(hot);
      const txAsset = {
        id: 'asset-1',
        tag: 'A-1',
        status: AssetStatus.OPERATIONAL,
      };
      const txManager = {
        findOne: jest.fn(async () => txAsset),
        create: jest.fn((_e: unknown, plain: object) => plain),
        save: jest.fn(async (e: object) => ({ id: 'x', ...e })),
        getRepository: jest.fn(() => ({ exists: jest.fn(async () => false) })),
      };
      dataSource.transaction.mockImplementation((cb: any) => cb(txManager));

      await service.evaluateAsset('asset-1');

      expect(txAsset.status).toBe(AssetStatus.CRITICAL);
      expect(assetHistoryService.record).toHaveBeenCalledWith(
        txManager,
        expect.objectContaining({
          previousStatus: AssetStatus.OPERATIONAL,
          newStatus: AssetStatus.CRITICAL,
        }),
      );
      expect(notificationsService.record).toHaveBeenCalledTimes(1);
    });
  });

  describe('notification lifecycle / recurrence', () => {
    const hot = [{ temperature: 90 }, { temperature: 90 }, { temperature: 90 }];
    let txAsset: { id: string; tag: string; status: AssetStatus };
    let txWorkOrderExists: jest.Mock;
    let txManager: {
      findOne: jest.Mock;
      create: jest.Mock;
      save: jest.Mock;
      getRepository: jest.Mock;
    };

    beforeEach(() => {
      readingRepo.find.mockResolvedValue(hot);
      txAsset = { id: 'asset-1', tag: 'A-1', status: AssetStatus.OPERATIONAL };
      txWorkOrderExists = jest.fn(async () => false);
      txManager = {
        findOne: jest.fn(async () => txAsset),
        create: jest.fn((_e: unknown, plain: object) => plain),
        save: jest.fn(async (e: object) => ({ id: 'x', ...e })),
        getRepository: jest.fn(() => ({ exists: txWorkOrderExists })),
      };
      dataSource.transaction.mockImplementation((cb: any) => cb(txManager));
    });

    it('creates a new alert + work order after the previous notification was resolved', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.OPERATIONAL,
        tag: 'A-1',
      });
      // previous notification already RESOLVED -> nothing active
      notificationsService.hasActiveNotification.mockResolvedValue(false);

      await service.evaluateAsset('asset-1');

      expect(txAsset.status).toBe(AssetStatus.CRITICAL);
      expect(notificationsService.record).toHaveBeenCalledTimes(1);
      expect(notificationsService.resolveActive).not.toHaveBeenCalled();
    });

    it('re-raises a work order when the asset is CRITICAL with an open alert but no active AUTO work order (cancelled), without duplicating the alert', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.CRITICAL,
      });
      txAsset.status = AssetStatus.CRITICAL;
      notificationsService.hasActiveNotification.mockResolvedValue(true);

      await service.evaluateAsset('asset-1');

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      // A new AUTO work order is opened...
      expect(txManager.create).toHaveBeenCalledWith(
        WorkOrder,
        expect.objectContaining({
          assetId: 'asset-1',
          source: WorkOrderSource.AUTO,
          status: WorkOrderStatus.OPEN,
          priority: WorkOrderPriority.CRITICAL,
        }),
      );
      expect(auditService.record).toHaveBeenCalledWith(
        txManager,
        expect.objectContaining({
          entityType: 'WorkOrder',
          action: 'AUTO_CREATE',
        }),
      );
      // ...but the open alert is kept: no second notification, no resolve.
      expect(notificationsService.record).not.toHaveBeenCalled();
      expect(notificationsService.resolveActive).not.toHaveBeenCalled();
      // The asset is already CRITICAL: no redundant status change is recorded.
      expect(txAsset.status).toBe(AssetStatus.CRITICAL);
      expect(assetHistoryService.record).not.toHaveBeenCalled();
      expect(auditService.record).not.toHaveBeenCalledWith(
        txManager,
        expect.objectContaining({ entityType: 'Asset' }),
      );
    });

    it('re-raises a work order for a CRITICAL asset whose alert was already resolved, with a fresh alert', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.CRITICAL,
      });
      txAsset.status = AssetStatus.CRITICAL;
      notificationsService.hasActiveNotification.mockResolvedValue(false);

      await service.evaluateAsset('asset-1');

      expect(txManager.create).toHaveBeenCalledWith(
        WorkOrder,
        expect.objectContaining({ source: WorkOrderSource.AUTO }),
      );
      expect(notificationsService.record).toHaveBeenCalledTimes(1);
    });

    it('treats an active notification as stale when the asset is no longer critical: resolves it and raises a new alert', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.OPERATIONAL,
        tag: 'A-1',
      });
      notificationsService.hasActiveNotification.mockResolvedValue(true);

      await service.evaluateAsset('asset-1');

      expect(notificationsService.resolveActive).toHaveBeenCalledWith(
        txManager,
        'CRITICAL_ASSET',
        'Asset',
        'asset-1',
      );
      expect(txAsset.status).toBe(AssetStatus.CRITICAL);
      expect(notificationsService.record).toHaveBeenCalledTimes(1);
    });

    it('concurrency: a competing worker already opened an AUTO work order -> authoritative re-check under the lock creates nothing', async () => {
      dataSource.manager.findOne.mockResolvedValue({
        id: 'asset-1',
        status: AssetStatus.OPERATIONAL,
        tag: 'A-1',
      });
      // outside the tx no active AUTO work order; inside, the other worker's
      // commit is visible
      workOrderRepo.exists.mockResolvedValue(false);
      txWorkOrderExists.mockResolvedValue(true);
      txAsset.status = AssetStatus.CRITICAL;

      await service.evaluateAsset('asset-1');

      expect(txManager.getRepository).toHaveBeenCalledWith(WorkOrder);
      expect(txWorkOrderExists).toHaveBeenCalledTimes(1);
      expect(txManager.save).not.toHaveBeenCalled();
      expect(notificationsService.record).not.toHaveBeenCalled();
      expect(auditService.record).not.toHaveBeenCalled();
    });
  });
});
