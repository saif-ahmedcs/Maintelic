import { ConflictException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { RequestUser } from '../auth/interfaces/request-user.interface';
import {
  WorkOrder,
  WorkOrderStatus,
} from '../work-orders/entities/work-order.entity';
import { RoleName } from './entities/role.entity';
import {
  ADMIN_SET_LOCK_KEY,
  ADMIN_SET_LOCK_NAMESPACE,
} from './last-active-admin-lock';
import { UsersService } from './users.service';

describe('UsersService', () => {
  let service: UsersService;
  let userRepo: {
    findOne: jest.Mock;
    createQueryBuilder: jest.Mock;
    find: jest.Mock;
  };
  let manager: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    createQueryBuilder: jest.Mock;
    getRepository: jest.Mock;
    query: jest.Mock;
  };
  let refreshTokenRepo: { update: jest.Mock };
  let dataSource: { transaction: jest.Mock };
  let auditService: { record: jest.Mock };

  const actor: RequestUser = {
    id: 'actor-1',
    email: 'admin@example.com',
    roles: [RoleName.ADMIN],
  };

  const adminRole = { id: 'role-admin', name: RoleName.ADMIN };
  const supervisorRole = { id: 'role-supervisor', name: RoleName.SUPERVISOR };
  const viewerRole = { id: 'role-viewer', name: RoleName.VIEWER };

  /** The count query used by the last-active-admin guard. */
  function mockCountQuery(count: number) {
    manager.createQueryBuilder.mockReturnValue({
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(count),
    });
  }

  beforeEach(() => {
    userRepo = {
      findOne: jest.fn(),
      createQueryBuilder: jest.fn(),
      find: jest.fn(),
    };
    refreshTokenRepo = { update: jest.fn(async () => undefined) };
    manager = {
      findOne: jest.fn(),
      create: jest.fn((_entity, plain) => plain),
      save: jest.fn(async (entity) => entity),
      // Entity-aware default: no work orders to release.
      find: jest.fn(async (entity: unknown) =>
        entity === WorkOrder ? [] : undefined,
      ),
      createQueryBuilder: jest.fn(),
      getRepository: jest.fn(() => refreshTokenRepo),
      // Raw SQL: only the admin-set advisory lock goes through this.
      query: jest.fn(async () => []),
    };
    dataSource = { transaction: jest.fn((cb) => cb(manager)) };
    auditService = { record: jest.fn(async () => ({})) };

    service = new UsersService(
      userRepo as any,
      dataSource as any,
      auditService as any,
    );
  });

  describe('findAllPaginated', () => {
    function mockListQuery(rows: { id: string }[], total: number) {
      const qb: any = {
        alias: 'user',
        andWhere: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([rows, total]),
      };
      userRepo.createQueryBuilder.mockReturnValue(qb);
      return qb;
    }

    const baseQuery = { page: 1, limit: 20, sortDir: 'DESC' as const };

    it('applies the active filter and the role filter as a filter-only join', async () => {
      const qb = mockListQuery([], 0);

      await service.findAllPaginated({
        ...baseQuery,
        active: false,
        role: RoleName.SUPERVISOR,
      } as any);

      expect(qb.andWhere).toHaveBeenCalledWith('user.isActive = :active', {
        active: false,
      });
      expect(qb.innerJoin).toHaveBeenCalledWith(
        'user.roles',
        'roleFilter',
        'roleFilter.name = :role',
        { role: RoleName.SUPERVISOR },
      );
    });

    it('re-fetches the page by id so eager roles are hydrated, preserving order', async () => {
      mockListQuery([{ id: 'u2' }, { id: 'u1' }], 2);
      userRepo.find.mockResolvedValue([
        { id: 'u1', email: 'a@example.com', roles: [viewerRole] },
        { id: 'u2', email: 'b@example.com', roles: [adminRole] },
      ]);

      const result = await service.findAllPaginated(baseQuery as any);

      expect(result.data.map((u) => u.id)).toEqual(['u2', 'u1']);
      expect(result.data[0].roles).toEqual([adminRole]);
      expect(result.meta.total).toBe(2);
    });

    it('skips the re-fetch entirely when the page is empty', async () => {
      mockListQuery([], 0);

      const result = await service.findAllPaginated(baseQuery as any);

      expect(result.data).toEqual([]);
      expect(userRepo.find).not.toHaveBeenCalled();
    });
  });

  describe('findAssignablePaginated (P2-3)', () => {
    function mockAssigneeQuery(rows: { id: string }[], total: number) {
      const qb: any = {
        alias: 'user',
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        innerJoin: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([rows, total]),
      };
      userRepo.createQueryBuilder.mockReturnValue(qb);
      return qb;
    }

    const baseQuery = { page: 2, limit: 10, sortDir: 'ASC' as const };

    it('selects only id, name and email, so no password hash is ever loaded', async () => {
      const qb = mockAssigneeQuery([], 0);

      await service.findAssignablePaginated(baseQuery as any);

      expect(qb.select).toHaveBeenCalledWith([
        'user.id',
        'user.name',
        'user.email',
      ]);
    });

    it('restricts to active users holding exactly the work order assignee roles', async () => {
      const qb = mockAssigneeQuery([], 0);

      await service.findAssignablePaginated(baseQuery as any);

      expect(qb.where).toHaveBeenCalledWith('user.isActive = :active', {
        active: true,
      });
      expect(qb.innerJoin).toHaveBeenCalledWith(
        'user.roles',
        'assigneeRole',
        'assigneeRole.name IN (:...roles)',
        {
          roles: [RoleName.ADMIN, RoleName.SUPERVISOR, RoleName.TECHNICIAN],
        },
      );
      const { roles } = qb.innerJoin.mock.calls[0][3];
      expect(roles).not.toContain(RoleName.VIEWER);
    });

    it('paginates with the caller page and limit and returns the rows and meta', async () => {
      const qb = mockAssigneeQuery([{ id: 'u1' }, { id: 'u2' }], 12);

      const result = await service.findAssignablePaginated(baseQuery as any);

      expect(qb.skip).toHaveBeenCalledWith(10);
      expect(qb.take).toHaveBeenCalledWith(10);
      expect(result.data.map((u) => u.id)).toEqual(['u1', 'u2']);
      expect(result.meta).toEqual({
        page: 2,
        limit: 10,
        total: 12,
        totalPages: 2,
      });
    });

    it('does not re-fetch full user rows (so roles and other fields are not loaded)', async () => {
      mockAssigneeQuery([{ id: 'u1' }], 1);

      await service.findAssignablePaginated(baseQuery as any);

      expect(userRepo.find).not.toHaveBeenCalled();
    });

    it('ignores a sort column that is not whitelisted', async () => {
      const qb = mockAssigneeQuery([], 0);

      await service.findAssignablePaginated({
        ...baseQuery,
        sortBy: 'user.passwordHash',
      } as any);

      expect(qb.orderBy).toHaveBeenCalledWith('user.email', 'ASC');
    });
  });

  describe('createUser', () => {
    const dto = {
      email: 'new@example.com',
      name: 'New Person',
      roles: [RoleName.SUPERVISOR],
    };

    it('throws ConflictException if the email already exists', async () => {
      manager.findOne.mockResolvedValue({ id: 'existing' });

      await expect(service.createUser(dto as any, actor)).rejects.toThrow(
        ConflictException,
      );
      expect(auditService.record).not.toHaveBeenCalled();
    });

    it('throws NotFoundException if a requested role is not seeded', async () => {
      manager.findOne.mockResolvedValue(null);
      manager.find.mockResolvedValue([]); // no roles found

      await expect(service.createUser(dto as any, actor)).rejects.toThrow(
        NotFoundException,
      );
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('generates and hashes a temporary password, and returns it in plain text exactly once', async () => {
      manager.findOne.mockResolvedValue(null);
      manager.find.mockResolvedValue([supervisorRole]);

      const result = await service.createUser(dto as any, actor);

      expect(result.temporaryPassword).toHaveLength(16);
      expect(result.user.passwordHash).toBeDefined();
      expect(result.user.passwordHash).not.toBe(result.temporaryPassword);
      await expect(
        bcrypt.compare(result.temporaryPassword, result.user.passwordHash),
      ).resolves.toBe(true);
    });

    it('sets mustChangePassword so the temporary password forces a change at first sign-in (B3/D5)', async () => {
      manager.findOne.mockResolvedValue(null);
      manager.find.mockResolvedValue([supervisorRole]);

      const result = await service.createUser(dto as any, actor);

      expect(result.user.mustChangePassword).toBe(true);
    });

    it('records a CREATE audit entry that never includes the password', async () => {
      manager.findOne.mockResolvedValue(null);
      manager.find.mockResolvedValue([supervisorRole]);

      await service.createUser(dto as any, actor);

      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          actorUserId: 'actor-1',
          entityType: 'User',
          action: 'CREATE',
          before: null,
          after: {
            email: dto.email,
            name: dto.name,
            roles: [RoleName.SUPERVISOR],
          },
        }),
      );
      const [, params] = auditService.record.mock.calls[0];
      expect(JSON.stringify(params)).not.toMatch(/password/i);
    });
  });

  describe('updateProfile', () => {
    it('throws NotFoundException when the user does not exist', async () => {
      manager.findOne.mockResolvedValue(null);

      await expect(
        service.updateProfile('missing', { name: 'X' } as any, actor),
      ).rejects.toThrow(NotFoundException);
    });

    it('updates the name with no guard involved', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        name: 'Old Name',
        isActive: true,
        roles: [viewerRole],
      });

      const result = await service.updateProfile(
        'user-1',
        { name: 'New Name' } as any,
        actor,
      );

      expect(result.user.name).toBe('New Name');
      expect(result.justDeactivated).toBe(false);
      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('deactivates a non-admin without consulting the last-admin guard', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        name: 'Tech',
        isActive: true,
        roles: [viewerRole],
      });

      const result = await service.updateProfile(
        'user-1',
        { active: false } as any,
        actor,
      );

      expect(result.user.isActive).toBe(false);
      expect(result.justDeactivated).toBe(true);
      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('throws ConflictException deactivating the last active admin', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        name: 'Admin',
        isActive: true,
        roles: [adminRole],
      });
      mockCountQuery(0);

      await expect(
        service.updateProfile('admin-1', { active: false } as any, actor),
      ).rejects.toThrow(
        new ConflictException('At least one active admin is required.'),
      );
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('allows deactivating an admin when another active admin exists', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        name: 'Admin',
        isActive: true,
        roles: [adminRole],
      });
      mockCountQuery(1);

      const result = await service.updateProfile(
        'admin-1',
        { active: false } as any,
        actor,
      );

      expect(result.justDeactivated).toBe(true);
      expect(result.user.isActive).toBe(false);
    });

    it('never guards a no-op or a reactivation', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        name: 'Admin',
        isActive: false,
        roles: [adminRole],
      });

      const result = await service.updateProfile(
        'admin-1',
        { active: true } as any,
        actor,
      );

      expect(result.justDeactivated).toBe(false);
      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('writes an UPDATE audit entry with accurate before/after values', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        name: 'Old Name',
        isActive: true,
        roles: [viewerRole],
      });

      await service.updateProfile(
        'user-1',
        { name: 'New Name', active: false } as any,
        actor,
      );

      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: 'UPDATE',
          before: { name: 'Old Name', isActive: true },
          after: { name: 'New Name', isActive: false },
        }),
      );
    });
  });

  describe('updateRoles', () => {
    it('throws NotFoundException when the user does not exist', async () => {
      manager.findOne.mockResolvedValue(null);

      await expect(
        service.updateRoles(
          'missing',
          { roles: [RoleName.VIEWER] } as any,
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException when a requested role is not seeded', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        isActive: true,
        roles: [viewerRole],
      });
      manager.find.mockResolvedValue([]);

      await expect(
        service.updateRoles(
          'user-1',
          { roles: [RoleName.TECHNICIAN] } as any,
          actor,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('throws ConflictException removing ADMIN from the last active admin', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        isActive: true,
        roles: [adminRole],
      });
      manager.find.mockResolvedValue([viewerRole]);
      mockCountQuery(0);

      await expect(
        service.updateRoles(
          'admin-1',
          { roles: [RoleName.VIEWER] } as any,
          actor,
        ),
      ).rejects.toThrow(
        new ConflictException('At least one active admin is required.'),
      );
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('allows removing ADMIN when another active admin exists', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        isActive: true,
        roles: [adminRole],
      });
      manager.find.mockResolvedValue([viewerRole]);
      mockCountQuery(1);

      const result = await service.updateRoles(
        'admin-1',
        { roles: [RoleName.VIEWER] } as any,
        actor,
      );

      expect(result.roles).toEqual([viewerRole]);
    });

    it('allows adding roles, keeping ADMIN, without consulting the guard', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        isActive: true,
        roles: [adminRole],
      });
      manager.find.mockResolvedValue([adminRole, supervisorRole]);

      await service.updateRoles(
        'admin-1',
        { roles: [RoleName.ADMIN, RoleName.SUPERVISOR] } as any,
        actor,
      );

      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('never guards role changes on an already-inactive admin', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        isActive: false,
        roles: [adminRole],
      });
      manager.find.mockResolvedValue([viewerRole]);

      await service.updateRoles(
        'admin-1',
        { roles: [RoleName.VIEWER] } as any,
        actor,
      );

      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('de-duplicates repeated role names before resolving them', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        isActive: true,
        roles: [viewerRole],
      });
      manager.find.mockResolvedValue([supervisorRole]);

      await service.updateRoles(
        'user-1',
        { roles: [RoleName.SUPERVISOR, RoleName.SUPERVISOR] } as any,
        actor,
      );

      expect(manager.find).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          where: { name: expect.anything() },
        }),
      );
    });

    it('writes a ROLES_UPDATE audit entry with accurate before/after values', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        isActive: true,
        roles: [viewerRole],
      });
      manager.find.mockResolvedValue([supervisorRole]);

      await service.updateRoles(
        'user-1',
        { roles: [RoleName.SUPERVISOR] } as any,
        actor,
      );

      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: 'ROLES_UPDATE',
          before: { roles: [RoleName.VIEWER] },
          after: { roles: [RoleName.SUPERVISOR] },
        }),
      );
    });
  });

  describe('last-active-admin lock (P2-2)', () => {
    const LOCK_SQL = 'SELECT pg_advisory_xact_lock($1::int4, $2::int4)';
    const lockCalls = () =>
      manager.query.mock.calls.filter(([sql]) => sql === LOCK_SQL);
    const rowLockCall = () =>
      manager.findOne.mock.calls.find(
        ([, options]) => options?.lock?.mode === 'pessimistic_write',
      );

    function orderOf(mock: jest.Mock, callIndex = 0) {
      return mock.mock.invocationCallOrder[callIndex];
    }

    const activeAdmin = () => ({
      id: 'admin-1',
      name: 'Admin',
      isActive: true,
      roles: [adminRole],
    });

    it('acquires the advisory lock with the shared two-int key when deactivating', async () => {
      manager.findOne.mockResolvedValue(activeAdmin());
      mockCountQuery(1);

      await service.updateProfile('admin-1', { active: false } as any, actor);

      expect(manager.query).toHaveBeenCalledWith(LOCK_SQL, [
        ADMIN_SET_LOCK_NAMESPACE,
        ADMIN_SET_LOCK_KEY,
      ]);
      expect(lockCalls()).toHaveLength(1);
    });

    it('takes the admin-set lock BEFORE the target user row lock on deactivation', async () => {
      manager.findOne.mockResolvedValue(activeAdmin());
      mockCountQuery(1);

      await service.updateProfile('admin-1', { active: false } as any, actor);

      expect(orderOf(manager.query)).toBeLessThan(orderOf(manager.findOne));
      expect(rowLockCall()).toBeDefined();
    });

    it('takes the admin-set lock BEFORE the target user row lock on a role change without ADMIN', async () => {
      manager.findOne.mockResolvedValue(activeAdmin());
      manager.find.mockResolvedValue([viewerRole]);
      mockCountQuery(1);

      await service.updateRoles(
        'admin-1',
        { roles: [RoleName.VIEWER] } as any,
        actor,
      );

      expect(lockCalls()).toHaveLength(1);
      expect(orderOf(manager.query)).toBeLessThan(orderOf(manager.findOne));
    });

    it('takes the lock before the guard counts the remaining admins', async () => {
      manager.findOne.mockResolvedValue(activeAdmin());
      mockCountQuery(1);

      await service.updateProfile('admin-1', { active: false } as any, actor);

      expect(orderOf(manager.query)).toBeLessThan(
        orderOf(manager.createQueryBuilder),
      );
    });

    it('still holds the lock (taken first) when the guard rejects the last admin', async () => {
      manager.findOne.mockResolvedValue(activeAdmin());
      mockCountQuery(0);

      await expect(
        service.updateProfile('admin-1', { active: false } as any, actor),
      ).rejects.toThrow(ConflictException);

      expect(lockCalls()).toHaveLength(1);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('takes the lock for a non-admin deactivation request too, because the role is unknown until the row is locked', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        isActive: true,
        roles: [viewerRole],
      });

      await service.updateProfile('user-1', { active: false } as any, actor);

      expect(lockCalls()).toHaveLength(1);
      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });

    it.each([
      ['a name-only update', { name: 'Renamed' }],
      ['a reactivation', { active: true }],
      ['a name update with reactivation', { name: 'Renamed', active: true }],
    ])('does not take the lock for %s', async (_label, dto) => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        name: 'Admin',
        isActive: true,
        roles: [adminRole],
      });

      await service.updateProfile('admin-1', dto as any, actor);

      expect(lockCalls()).toHaveLength(0);
    });

    it('does not take the lock when the new role set keeps ADMIN', async () => {
      manager.findOne.mockResolvedValue(activeAdmin());
      manager.find.mockResolvedValue([adminRole, supervisorRole]);

      await service.updateRoles(
        'admin-1',
        { roles: [RoleName.ADMIN, RoleName.SUPERVISOR] } as any,
        actor,
      );

      expect(lockCalls()).toHaveLength(0);
    });

    it('does not take the lock for createUser or resetPassword', async () => {
      manager.findOne.mockResolvedValueOnce(null);
      manager.find.mockResolvedValueOnce([adminRole]);
      await service.createUser(
        {
          email: 'new@example.com',
          name: 'New',
          roles: [RoleName.ADMIN],
        } as any,
        actor,
      );

      manager.findOne.mockResolvedValueOnce({ id: 'user-1', roles: [] });
      await service.resetPassword('user-1', actor);

      expect(lockCalls()).toHaveLength(0);
    });

    it('releases nothing and audits nothing when the guard rejects after taking the lock', async () => {
      manager.findOne.mockResolvedValue(activeAdmin());
      manager.find.mockResolvedValue([viewerRole]);
      mockCountQuery(0);

      await expect(
        service.updateRoles(
          'admin-1',
          { roles: [RoleName.VIEWER] } as any,
          actor,
        ),
      ).rejects.toThrow(ConflictException);

      expect(auditService.record).not.toHaveBeenCalled();
      expect(
        manager.find.mock.calls.some(([entity]) => entity === WorkOrder),
      ).toBe(false);
    });
  });

  describe('resetPassword (B3)', () => {
    it('throws NotFoundException when the user does not exist', async () => {
      manager.findOne.mockResolvedValue(null);

      await expect(service.resetPassword('missing', actor)).rejects.toThrow(
        NotFoundException,
      );
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('generates and hashes a new temporary password, sets mustChangePassword, and returns the password exactly once', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        passwordHash: 'old-hash',
        mustChangePassword: false,
      });

      const result = await service.resetPassword('user-1', actor);

      expect(result.temporaryPassword).toHaveLength(16);
      expect(result.user.mustChangePassword).toBe(true);
      expect(result.user.passwordHash).not.toBe('old-hash');
      expect(result.user.passwordHash).not.toBe(result.temporaryPassword);
      await expect(
        bcrypt.compare(result.temporaryPassword, result.user.passwordHash),
      ).resolves.toBe(true);
    });

    it('revokes every refresh token for the user in the same transaction as the reset', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        passwordHash: 'old-hash',
        mustChangePassword: false,
      });

      await service.resetPassword('user-1', actor);

      expect(manager.getRepository).toHaveBeenCalled();
      expect(refreshTokenRepo.update).toHaveBeenCalledWith(
        { userId: 'user-1', revokedAt: expect.anything() },
        { revokedAt: expect.any(Date) },
      );
    });

    it('records a PASSWORD_RESET audit entry that never includes the password itself', async () => {
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        passwordHash: 'old-hash',
        mustChangePassword: false,
      });

      const result = await service.resetPassword('user-1', actor);

      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          actorUserId: 'actor-1',
          entityType: 'User',
          entityId: 'user-1',
          action: 'PASSWORD_RESET',
          before: null,
          after: { mustChangePassword: true },
        }),
      );
      const [, params] = auditService.record.mock.calls[0];
      expect(JSON.stringify(params)).not.toContain(result.temporaryPassword);
      expect(JSON.stringify(params)).not.toContain(result.user.passwordHash);
    });
  });

  describe('work order release', () => {
    const technicianRole = { id: 'role-tech', name: RoleName.TECHNICIAN };
    let assigned: any;
    let inProgress: any;
    let blocked: any;

    function mockFind(roles: unknown[], workOrders: unknown[]) {
      manager.find.mockImplementation(async (entity: unknown) =>
        entity === WorkOrder ? workOrders : roles,
      );
    }

    beforeEach(() => {
      assigned = {
        id: 'wo-assigned',
        status: WorkOrderStatus.ASSIGNED,
        assignedToUserId: 'user-1',
        assignedAt: new Date(),
      };
      inProgress = {
        id: 'wo-progress',
        status: WorkOrderStatus.IN_PROGRESS,
        assignedToUserId: 'user-1',
        assignedAt: new Date(),
      };
      blocked = {
        id: 'wo-blocked',
        status: WorkOrderStatus.BLOCKED,
        assignedToUserId: 'user-1',
        assignedAt: new Date(),
      };
      manager.findOne.mockResolvedValue({
        id: 'user-1',
        name: 'Tech',
        isActive: true,
        roles: [technicianRole],
      });
    });

    it('locks the user row FOR UPDATE (users table only) before changing it', async () => {
      await service.updateProfile('user-1', { active: false } as any, actor);

      expect(manager.findOne).toHaveBeenCalledWith(expect.anything(), {
        where: { id: 'user-1' },
        lock: { mode: 'pessimistic_write', tables: ['users'] },
      });
    });

    it('on deactivation, returns ASSIGNED to OPEN and unassigns IN_PROGRESS/BLOCKED keeping their status', async () => {
      mockFind([], [assigned, inProgress, blocked]);

      await service.updateProfile('user-1', { active: false } as any, actor);

      expect(assigned).toMatchObject({
        status: WorkOrderStatus.OPEN,
        assignedToUserId: null,
        assignedAt: null,
      });
      expect(inProgress).toMatchObject({
        status: WorkOrderStatus.IN_PROGRESS,
        assignedToUserId: null,
      });
      expect(blocked).toMatchObject({
        status: WorkOrderStatus.BLOCKED,
        assignedToUserId: null,
      });
      expect(manager.save).toHaveBeenCalledWith(assigned);
      expect(manager.save).toHaveBeenCalledWith(inProgress);
      expect(manager.save).toHaveBeenCalledWith(blocked);
    });

    it("selects only the deactivated user's non-terminal work orders, under a write lock", async () => {
      await service.updateProfile('user-1', { active: false } as any, actor);

      const call = manager.find.mock.calls.find(([e]) => e === WorkOrder)!;
      const options = call[1];
      expect(options.where.assignedToUserId).toBe('user-1');
      const statuses = options.where.status._value;
      expect(statuses).toEqual([
        WorkOrderStatus.OPEN,
        WorkOrderStatus.ASSIGNED,
        WorkOrderStatus.IN_PROGRESS,
        WorkOrderStatus.BLOCKED,
      ]);
      expect(options.lock).toEqual({ mode: 'pessimistic_write' });
    });

    it('writes one UNASSIGN audit entry per released work order', async () => {
      mockFind([], [assigned, inProgress]);

      await service.updateProfile('user-1', { active: false } as any, actor);

      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          actorUserId: 'actor-1',
          entityType: 'WorkOrder',
          entityId: 'wo-assigned',
          action: 'UNASSIGN',
          source: 'user-deactivation',
          before: {
            status: WorkOrderStatus.ASSIGNED,
            assignedToUserId: 'user-1',
          },
          after: { status: WorkOrderStatus.OPEN, assignedToUserId: null },
        }),
      );
      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          entityId: 'wo-progress',
          action: 'UNASSIGN',
          after: {
            status: WorkOrderStatus.IN_PROGRESS,
            assignedToUserId: null,
          },
        }),
      );
      // user UPDATE + two UNASSIGN
      expect(auditService.record).toHaveBeenCalledTimes(3);
    });

    it('does not release anything on a rename, a no-op or a reactivation', async () => {
      mockFind([], [assigned]);
      await service.updateProfile('user-1', { name: 'New' } as any, actor);

      const inactiveUser = () => ({
        id: 'user-1',
        name: 'Tech',
        isActive: false,
        roles: [technicianRole],
      });
      manager.findOne.mockResolvedValueOnce(inactiveUser());
      await service.updateProfile('user-1', { active: true } as any, actor);
      // already inactive: deactivating again is a no-op
      manager.findOne.mockResolvedValueOnce(inactiveUser());
      await service.updateProfile('user-1', { active: false } as any, actor);

      expect(assigned.assignedToUserId).toBe('user-1');
      expect(manager.find).not.toHaveBeenCalledWith(
        WorkOrder,
        expect.anything(),
      );
    });

    it('does not release when the last-admin guard rejects the deactivation', async () => {
      manager.findOne.mockResolvedValue({
        id: 'admin-1',
        name: 'Admin',
        isActive: true,
        roles: [adminRole],
      });
      mockCountQuery(0);

      await expect(
        service.updateProfile('admin-1', { active: false } as any, actor),
      ).rejects.toThrow(ConflictException);
      expect(manager.find).not.toHaveBeenCalledWith(
        WorkOrder,
        expect.anything(),
      );
    });

    it('propagates a release failure so the deactivation rolls back', async () => {
      mockFind([], [assigned]);
      auditService.record
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error('audit down'));

      await expect(
        service.updateProfile('user-1', { active: false } as any, actor),
      ).rejects.toThrow('audit down');
    });

    it('releases work orders when a role change leaves no eligible role', async () => {
      mockFind([viewerRole], [assigned, inProgress]);

      await service.updateRoles(
        'user-1',
        { roles: [RoleName.VIEWER] } as any,
        actor,
      );

      expect(assigned).toMatchObject({
        status: WorkOrderStatus.OPEN,
        assignedToUserId: null,
      });
      expect(inProgress.assignedToUserId).toBeNull();
      expect(auditService.record).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: 'UNASSIGN',
          source: 'user-role-change',
        }),
      );
    });

    it('keeps work orders when the new role set still includes an eligible role', async () => {
      mockFind([supervisorRole, viewerRole], [assigned]);

      await service.updateRoles(
        'user-1',
        { roles: [RoleName.SUPERVISOR, RoleName.VIEWER] } as any,
        actor,
      );

      expect(assigned.assignedToUserId).toBe('user-1');
      expect(manager.find).not.toHaveBeenCalledWith(
        WorkOrder,
        expect.anything(),
      );
    });
  });
});
