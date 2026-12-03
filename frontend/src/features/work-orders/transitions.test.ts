import { describe, expect, it } from 'vitest';
import { can, type Role } from '../../lib/auth/roles';
import type { WorkOrderStatus } from './api';
import {
  actionTargetStatus,
  canPerformAction,
  canPickAssignee,
  nextActions,
  type WorkOrderAction,
  type WorkOrderActor,
} from './transitions';

const BACKEND_ALLOWED_TRANSITIONS: Record<WorkOrderStatus, WorkOrderStatus[]> =
  {
    OPEN: ['ASSIGNED', 'CANCELLED'],
    ASSIGNED: ['IN_PROGRESS', 'CANCELLED'],
    IN_PROGRESS: ['COMPLETED', 'BLOCKED', 'CANCELLED'],
    BLOCKED: ['IN_PROGRESS', 'CANCELLED'],
    COMPLETED: [],
    CANCELLED: [],
  };

const ALL_STATUSES = Object.keys(
  BACKEND_ALLOWED_TRANSITIONS,
) as WorkOrderStatus[];

describe('nextActions', () => {
  it.each(ALL_STATUSES)(
    'every action offered for %s targets a status the backend allows',
    (status) => {
      for (const action of nextActions[status]) {
        const target = actionTargetStatus[action];
        expect(BACKEND_ALLOWED_TRANSITIONS[status]).toContain(target);
      }
    },
  );

  it('offers no action for a terminal status', () => {
    expect(nextActions.COMPLETED).toEqual([]);
    expect(nextActions.CANCELLED).toEqual([]);
  });

  it('offers block only for IN_PROGRESS', () => {
    for (const status of ALL_STATUSES) {
      if (status === 'IN_PROGRESS') {
        expect(nextActions[status]).toContain('block');
      } else {
        expect(nextActions[status]).not.toContain('block');
      }
    }
  });
});

describe('canPerformAction', () => {
  const ME = 'user-me';
  const OTHER = 'user-other';

  const actor = (...roles: Role[]): WorkOrderActor => ({ id: ME, roles });
  const assignedTo = (assignedToUserId: string | null) => ({
    assignedToUserId,
  });

  describe.each(['start', 'block', 'complete'] as WorkOrderAction[])(
    '%s (assignee or ADMIN/SUPERVISOR)',
    (action) => {
      it('allows the assigned TECHNICIAN', () => {
        expect(
          canPerformAction(action, actor('TECHNICIAN'), assignedTo(ME)),
        ).toBe(true);
      });

      it('denies a TECHNICIAN when it is assigned to someone else', () => {
        expect(
          canPerformAction(action, actor('TECHNICIAN'), assignedTo(OTHER)),
        ).toBe(false);
      });

      it('denies a TECHNICIAN when it is unassigned', () => {
        expect(
          canPerformAction(action, actor('TECHNICIAN'), assignedTo(null)),
        ).toBe(false);
      });

      it.each(['ADMIN', 'SUPERVISOR'] as Role[])(
        'allows %s whoever the assignee is, including nobody',
        (role) => {
          for (const assignee of [ME, OTHER, null]) {
            expect(
              canPerformAction(action, actor(role), assignedTo(assignee)),
            ).toBe(true);
          }
        },
      );

      it('denies a VIEWER even when they are the assignee', () => {
        expect(canPerformAction(action, actor('VIEWER'), assignedTo(ME))).toBe(
          false,
        );
      });

      it('denies a user with no roles', () => {
        expect(canPerformAction(action, actor(), assignedTo(ME))).toBe(false);
      });

      it('denies a signed-in user whose id is unknown, even on an unassigned order', () => {
        expect(
          canPerformAction(
            action,
            { id: undefined, roles: ['TECHNICIAN'] },
            assignedTo(null),
          ),
        ).toBe(false);
      });

      it('treats a user holding TECHNICIAN and SUPERVISOR as privileged', () => {
        expect(
          canPerformAction(
            action,
            actor('TECHNICIAN', 'SUPERVISOR'),
            assignedTo(OTHER),
          ),
        ).toBe(true);
      });
    },
  );

  describe('cancel (ADMIN/SUPERVISOR only, assignee irrelevant)', () => {
    it.each(['ADMIN', 'SUPERVISOR'] as Role[])('allows %s', (role) => {
      for (const assignee of [ME, OTHER, null]) {
        expect(
          canPerformAction('cancel', actor(role), assignedTo(assignee)),
        ).toBe(true);
      }
    });

    it.each(['TECHNICIAN', 'VIEWER'] as Role[])(
      'denies %s even as the assignee',
      (role) => {
        expect(canPerformAction('cancel', actor(role), assignedTo(ME))).toBe(
          false,
        );
      },
    );
  });

  describe('assign (to self)', () => {
    it('allows a TECHNICIAN on an unassigned work order', () => {
      expect(
        canPerformAction('assign', actor('TECHNICIAN'), assignedTo(null)),
      ).toBe(true);
    });

    it('allows a TECHNICIAN when it is already assigned to them', () => {
      expect(
        canPerformAction('assign', actor('TECHNICIAN'), assignedTo(ME)),
      ).toBe(true);
    });

    it('denies a TECHNICIAN when it is held by someone else', () => {
      expect(
        canPerformAction('assign', actor('TECHNICIAN'), assignedTo(OTHER)),
      ).toBe(false);
    });

    it.each(['ADMIN', 'SUPERVISOR'] as Role[])(
      'allows %s even when it is held by someone else',
      (role) => {
        expect(canPerformAction('assign', actor(role), assignedTo(OTHER))).toBe(
          true,
        );
      },
    );

    it('denies a VIEWER', () => {
      expect(
        canPerformAction('assign', actor('VIEWER'), assignedTo(null)),
      ).toBe(false);
    });
  });
});

describe('canPickAssignee', () => {
  const actor = (...roles: Role[]): WorkOrderActor => ({
    id: 'user-me',
    roles,
  });

  it.each(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'BLOCKED'] as WorkOrderStatus[])(
    'allows an ADMIN to assign or reassign a %s work order',
    (status) => {
      expect(canPickAssignee(actor('ADMIN'), { status })).toBe(true);
    },
  );

  it.each(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'BLOCKED'] as WorkOrderStatus[])(
    'allows a SUPERVISOR to assign or reassign a %s work order (P2-3)',
    (status) => {
      expect(canPickAssignee(actor('SUPERVISOR'), { status })).toBe(true);
    },
  );

  it.each(['COMPLETED', 'CANCELLED'] as WorkOrderStatus[])(
    'offers nothing on a %s work order, for ADMIN or SUPERVISOR',
    (status) => {
      expect(canPickAssignee(actor('ADMIN'), { status })).toBe(false);
      expect(canPickAssignee(actor('SUPERVISOR'), { status })).toBe(false);
    },
  );

  it.each(['TECHNICIAN', 'VIEWER'] as Role[])('denies a %s', (role) => {
    expect(canPickAssignee(actor(role), { status: 'ASSIGNED' })).toBe(false);
    expect(canPickAssignee(actor(role), { status: 'OPEN' })).toBe(false);
  });

  it('does not depend on user-management access', () => {
    expect(can.manageUsers(['SUPERVISOR'])).toBe(false);
    expect(canPickAssignee(actor('SUPERVISOR'), { status: 'OPEN' })).toBe(true);
  });

  it('denies a user with no roles', () => {
    expect(canPickAssignee(actor(), { status: 'ASSIGNED' })).toBe(false);
  });
});
