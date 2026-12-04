import type { Notification, NotificationStatus } from '../alerts/api';
import type { WorkOrder, WorkOrderStatus } from '../work-orders/api';

export const ACTIVE_WORK_ORDER_STATUSES: ReadonlySet<WorkOrderStatus> =
  new Set<WorkOrderStatus>(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'BLOCKED']);

export const ACTIVE_NOTIFICATION_STATUSES: ReadonlySet<NotificationStatus> =
  new Set<NotificationStatus>(['UNREAD', 'ACKNOWLEDGED']);

export function selectActiveAiNote(
  workOrders: readonly Pick<WorkOrder, 'status' | 'aiNote'>[] | undefined,
  notifications: readonly Pick<Notification, 'status' | 'aiNote'>[] | undefined,
): string | null {
  return (
    workOrders?.find(
      (workOrder) =>
        ACTIVE_WORK_ORDER_STATUSES.has(workOrder.status) && workOrder.aiNote,
    )?.aiNote ??
    notifications?.find(
      (notification) =>
        ACTIVE_NOTIFICATION_STATUSES.has(notification.status) &&
        notification.aiNote,
    )?.aiNote ??
    null
  );
}
