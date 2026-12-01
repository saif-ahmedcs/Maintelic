import { ConflictException, NotFoundException } from '@nestjs/common';
import { In } from 'typeorm';
import {
  Notification,
  NotificationStatus,
  NotificationType,
} from './entities/notification.entity';
import { NotificationsService } from './notifications.service';

describe('NotificationsService lifecycle', () => {
  let service: NotificationsService;
  let repo: { count: jest.Mock };
  let manager: { update: jest.Mock; getRepository: jest.Mock };
  let txRepo: { count: jest.Mock };
  let dataSource: { transaction: jest.Mock };
  let auditService: { record: jest.Mock };

  beforeEach(() => {
    repo = { count: jest.fn(async () => 0) };
    txRepo = { count: jest.fn(async () => 0) };
    manager = {
      update: jest.fn(async () => ({ affected: 1 })),
      getRepository: jest.fn(() => txRepo),
    };
    dataSource = {
      transaction: jest.fn(async (cb: (m: unknown) => unknown) => cb(manager)),
    };
    auditService = { record: jest.fn(async () => ({})) };
    service = new NotificationsService(
      repo as any,
      dataSource as any,
      auditService as any,
    );
  });

  describe('hasActiveNotification (deduplication)', () => {
    it('only counts UNREAD and ACKNOWLEDGED, so RESOLVED never suppresses a new occurrence', async () => {
      await service.hasActiveNotification(
        NotificationType.LOW_STOCK,
        'SparePart',
        'part-1',
      );

      expect(repo.count).toHaveBeenCalledWith({
        where: {
          type: NotificationType.LOW_STOCK,
          relatedEntityType: 'SparePart',
          relatedEntityId: 'part-1',
          status: In([
            NotificationStatus.UNREAD,
            NotificationStatus.ACKNOWLEDGED,
          ]),
        },
      });
    });

    it('is true while an active notification exists and false after it is resolved', async () => {
      repo.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      const args = [NotificationType.CRITICAL_ASSET, 'Asset', 'a-1'] as const;
      await expect(service.hasActiveNotification(...args)).resolves.toBe(true);
      await expect(service.hasActiveNotification(...args)).resolves.toBe(false);
    });

    it('runs on the transaction manager when one is given', async () => {
      txRepo.count.mockResolvedValue(1);

      const result = await service.hasActiveNotification(
        NotificationType.CRITICAL_ASSET,
        'Asset',
        'a-1',
        manager as any,
      );

      expect(result).toBe(true);
      expect(manager.getRepository).toHaveBeenCalledWith(Notification);
      expect(repo.count).not.toHaveBeenCalled();
    });
  });

  describe('resolveActive', () => {
    it('resolves only active notifications of that type and entity, as the system, preserving the rows', async () => {
      const count = await service.resolveActive(
        manager as any,
        NotificationType.LOW_STOCK,
        'SparePart',
        'part-1',
      );

      expect(count).toBe(1);
      const [entity, criteria, patch] = manager.update.mock.calls[0];
      expect(entity).toBe(Notification);
      expect(criteria).toEqual({
        type: NotificationType.LOW_STOCK,
        relatedEntityType: 'SparePart',
        relatedEntityId: 'part-1',
        status: In([
          NotificationStatus.UNREAD,
          NotificationStatus.ACKNOWLEDGED,
        ]),
      });
      expect(patch).toEqual({
        status: NotificationStatus.RESOLVED,
        resolvedAt: expect.any(Date),
        resolvedByUserId: null,
      });
    });

    it('reports 0 when nothing was active', async () => {
      manager.update.mockResolvedValue({});

      await expect(
        service.resolveActive(
          manager as any,
          NotificationType.LOW_STOCK,
          'SparePart',
          'part-1',
        ),
      ).resolves.toBe(0);
    });
  });

  describe('acknowledge / resolve audit logging', () => {
    const actor = { id: 'user-1', email: 'u@example.com', roles: [] } as any;

    const makeNotification = (status: NotificationStatus) =>
      ({
        id: 'n-1',
        type: NotificationType.LOW_STOCK,
        status,
        resolvedAt: null,
        resolvedByUserId: null,
      }) as unknown as Notification;

    // Wires manager.createQueryBuilder(...).setLock(...).where(...).getOne()
    // and manager.save to echo the mutated entity back.
    const wireManager = (found: Notification | null) => {
      const qb = {
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn(async () => found),
      };
      (manager as any).createQueryBuilder = jest.fn(() => qb);
      (manager as any).save = jest.fn(async (entity: Notification) => entity);
      return qb;
    };

    it('acknowledge records ACKNOWLEDGE on the transaction manager with before/after status', async () => {
      const qb = wireManager(makeNotification(NotificationStatus.UNREAD));

      const result = await service.acknowledge('n-1', actor);

      expect(result.status).toBe(NotificationStatus.ACKNOWLEDGED);
      expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(auditService.record).toHaveBeenCalledTimes(1);
      expect(auditService.record).toHaveBeenCalledWith(manager, {
        actorUserId: 'user-1',
        entityType: 'Notification',
        entityId: 'n-1',
        action: 'ACKNOWLEDGE',
        before: { status: NotificationStatus.UNREAD },
        after: { status: NotificationStatus.ACKNOWLEDGED },
        source: 'manual',
      });
    });

    it('resolve records RESOLVE with the resolver and timestamp, and the entity gets the same values', async () => {
      wireManager(makeNotification(NotificationStatus.ACKNOWLEDGED));

      const result = await service.resolve('n-1', actor);

      expect(result.status).toBe(NotificationStatus.RESOLVED);
      expect(result.resolvedByUserId).toBe('user-1');
      expect(auditService.record).toHaveBeenCalledTimes(1);
      expect(auditService.record).toHaveBeenCalledWith(manager, {
        actorUserId: 'user-1',
        entityType: 'Notification',
        entityId: 'n-1',
        action: 'RESOLVE',
        before: { status: NotificationStatus.ACKNOWLEDGED },
        after: {
          status: NotificationStatus.RESOLVED,
          resolvedAt: result.resolvedAt!.toISOString(),
          resolvedByUserId: 'user-1',
        },
        source: 'manual',
      });
    });

    it('writes the audit entry after the notification save, inside one transaction', async () => {
      wireManager(makeNotification(NotificationStatus.UNREAD));
      const order: string[] = [];
      (manager as any).save.mockImplementation(async (e: Notification) => {
        order.push('save');
        return e;
      });
      auditService.record.mockImplementation(async () => {
        order.push('audit');
        return {};
      });

      await service.resolve('n-1', actor);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['save', 'audit']);
    });

    it.each(['acknowledge', 'resolve'] as const)(
      '%s on a RESOLVED notification is rejected with 409 and writes no audit entry or save',
      async (method) => {
        wireManager(makeNotification(NotificationStatus.RESOLVED));

        await expect(service[method]('n-1', actor)).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect((manager as any).save).not.toHaveBeenCalled();
        expect(auditService.record).not.toHaveBeenCalled();
      },
    );

    it.each(['acknowledge', 'resolve'] as const)(
      '%s on a missing notification is rejected with 404 and writes no audit entry',
      async (method) => {
        wireManager(null);

        await expect(service[method]('missing', actor)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        expect((manager as any).save).not.toHaveBeenCalled();
        expect(auditService.record).not.toHaveBeenCalled();
      },
    );

    it.each(['acknowledge', 'resolve'] as const)(
      '%s propagates an audit failure so the surrounding transaction rolls back',
      async (method) => {
        wireManager(makeNotification(NotificationStatus.UNREAD));
        auditService.record.mockRejectedValue(new Error('audit down'));

        await expect(service[method]('n-1', actor)).rejects.toThrow(
          'audit down',
        );
      },
    );
  });
});
