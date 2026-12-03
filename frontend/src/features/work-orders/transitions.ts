import { can, type Role } from '../../lib/auth/roles';
import type { WorkOrder, WorkOrderStatus } from './api';

export type WorkOrderAction =
  'assign' | 'start' | 'complete' | 'block' | 'cancel';

export const nextActions: Record<WorkOrderStatus, WorkOrderAction[]> = {
  OPEN: ['assign', 'cancel'],
  ASSIGNED: ['start', 'cancel'],
  IN_PROGRESS: ['complete', 'block', 'cancel'],
  BLOCKED: ['start', 'cancel'],
  COMPLETED: [],
  CANCELLED: [],
};

/** The status each action moves a work order to, once it succeeds. */
export const actionTargetStatus: Record<WorkOrderAction, WorkOrderStatus> = {
  assign: 'ASSIGNED',
  start: 'IN_PROGRESS',
  complete: 'COMPLETED',
  block: 'BLOCKED',
  cancel: 'CANCELLED',
};

/** Active-voice button labels, per DESIGN.md's action-bar rule. */
export const actionLabel: Record<WorkOrderAction, string> = {
  assign: 'Assign to me',
  start: 'Start work',
  complete: 'Complete',
  block: 'Block work order',
  cancel: 'Cancel work order',
};

export interface WorkOrderActor {
  id: string | undefined;
  roles: Role[];
}

export function canPerformAction(
  action: WorkOrderAction,
  actor: WorkOrderActor,
  workOrder: Pick<WorkOrder, 'assignedToUserId'>,
): boolean {
  if (action === 'cancel') return can.cancelWorkOrder(actor.roles);
  if (!can.transitionWorkOrder(actor.roles)) return false;
  if (can.actOnAnyWorkOrder(actor.roles)) return true;

  const { assignedToUserId } = workOrder;
  if (action === 'assign') {
    return assignedToUserId === null || assignedToUserId === actor.id;
  }
  return actor.id !== undefined && assignedToUserId === actor.id;
}

const REASSIGNABLE_STATUSES: WorkOrderStatus[] = [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'BLOCKED',
];

export function canPickAssignee(
  actor: WorkOrderActor,
  workOrder: Pick<WorkOrder, 'status'>,
): boolean {
  return (
    can.actOnAnyWorkOrder(actor.roles) &&
    can.viewAssignees(actor.roles) &&
    REASSIGNABLE_STATUSES.includes(workOrder.status)
  );
}
