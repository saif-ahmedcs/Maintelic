import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../auth/guards/roles.guard';
import { RoleName } from '../users/entities/role.entity';
import { UsersController } from '../users/users.controller';
import { WorkOrdersController } from './work-orders.controller';

describe('WorkOrdersController assignee lookup (P2-3)', () => {
  let controller: WorkOrdersController;
  let usersService: { findAssignablePaginated: jest.Mock };
  const guard = new RolesGuard(new Reflector());

  beforeEach(() => {
    usersService = { findAssignablePaginated: jest.fn() };
    controller = new WorkOrdersController({} as any, usersService as any);
  });

  function canCall(
    controllerClass: new (...args: any[]) => unknown,
    handler: (...args: any[]) => unknown,
    roles: RoleName[],
  ): boolean {
    const context = {
      getHandler: () => handler,
      getClass: () => controllerClass,
      switchToHttp: () => ({
        getRequest: () => ({ user: { id: 'u-1', roles } }),
      }),
    } as unknown as ExecutionContext;
    try {
      return guard.canActivate(context);
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  describe('findAssignees', () => {
    it('maps each row to id/name/email only and passes meta through unchanged', async () => {
      usersService.findAssignablePaginated.mockResolvedValue({
        data: [
          {
            id: 'user-1',
            name: 'Tom Technician',
            email: 'tom@example.com',
            // Anything else on the entity must never reach the response.
            passwordHash: 'secret-hash',
            isActive: true,
            mustChangePassword: true,
            roles: [{ id: 'r-1', name: RoleName.TECHNICIAN }],
            createdAt: new Date('2026-01-01'),
          },
          { id: 'user-2', name: null, email: 'nameless@example.com' },
        ],
        meta: { page: 1, limit: 20, total: 2, totalPages: 1 },
      });

      const query = { page: 1, limit: 20, sortDir: 'ASC' } as any;
      const result = await controller.findAssignees(query);

      expect(usersService.findAssignablePaginated).toHaveBeenCalledWith(query);
      expect(result.data).toEqual([
        { id: 'user-1', name: 'Tom Technician', email: 'tom@example.com' },
        { id: 'user-2', name: null, email: 'nameless@example.com' },
      ]);
      expect(Object.keys(result.data[0]).sort()).toEqual([
        'email',
        'id',
        'name',
      ]);
      expect(result.meta).toEqual({
        page: 1,
        limit: 20,
        total: 2,
        totalPages: 1,
      });
    });
  });

  describe('role gating (real RolesGuard + route metadata)', () => {
    const lookup = WorkOrdersController.prototype.findAssignees;
    const assign = WorkOrdersController.prototype.assign;

    it.each([RoleName.ADMIN, RoleName.SUPERVISOR])(
      'lets a %s read the assignee lookup',
      (role) => {
        expect(canCall(WorkOrdersController, lookup, [role])).toBe(true);
      },
    );

    it.each([RoleName.TECHNICIAN, RoleName.VIEWER])(
      'forbids a %s from reading the assignee lookup',
      (role) => {
        expect(canCall(WorkOrdersController, lookup, [role])).toBe(false);
      },
    );

    it('forbids a user with no roles from reading the assignee lookup', () => {
      expect(canCall(WorkOrdersController, lookup, [])).toBe(false);
    });

    it('lets ADMIN and SUPERVISOR through the assign endpoint, and keeps VIEWER out', () => {
      expect(canCall(WorkOrdersController, assign, [RoleName.ADMIN])).toBe(
        true,
      );
      expect(canCall(WorkOrdersController, assign, [RoleName.SUPERVISOR])).toBe(
        true,
      );
      expect(canCall(WorkOrdersController, assign, [RoleName.VIEWER])).toBe(
        false,
      );
    });
  });

  describe('user administration stays ADMIN-only', () => {
    const adminOnlyHandlers: (keyof UsersController)[] = [
      'findAll',
      'create',
      'update',
      'resetPassword',
      'updateRoles',
    ];

    it.each(adminOnlyHandlers)(
      'GET/POST/PATCH/PUT users handler %s rejects SUPERVISOR, TECHNICIAN and VIEWER',
      (name) => {
        const handler = UsersController.prototype[name] as (
          ...args: any[]
        ) => unknown;
        for (const role of [
          RoleName.SUPERVISOR,
          RoleName.TECHNICIAN,
          RoleName.VIEWER,
        ]) {
          expect(canCall(UsersController, handler, [role])).toBe(false);
        }
        expect(canCall(UsersController, handler, [RoleName.ADMIN])).toBe(true);
      },
    );
  });
});
