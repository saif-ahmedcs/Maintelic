import type { Role } from '../../features/auth/api';

export type { Role };

export function hasAny(roles: Role[], allowed: Role[]): boolean {
  return roles.some((role) => allowed.includes(role));
}

export const can = {
  // POST/PATCH/DELETE /plants
  managePlants: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // POST/PATCH/DELETE /locations
  manageLocations: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // POST/PATCH/DELETE /asset-types
  manageAssetTypes: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // POST/PATCH/DELETE /assets, PATCH /assets/:id/status
  manageAssets: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // POST/PATCH/DELETE /maintenance-plans
  manageMaintenancePlans: (roles: Role[]) =>
    hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // POST /work-orders
  createWorkOrder: (roles: Role[]) =>
    hasAny(roles, ['ADMIN', 'SUPERVISOR', 'TECHNICIAN']),
  // PATCH /work-orders/:id/assign, /start, /block, /complete
  transitionWorkOrder: (roles: Role[]) =>
    hasAny(roles, ['ADMIN', 'SUPERVISOR', 'TECHNICIAN']),
  // PATCH /work-orders/:id/cancel
  cancelWorkOrder: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // WORK_ORDER_ASSIGNEE_ROLES: roles a work order may be assigned to
  beWorkOrderAssignee: (roles: Role[]) =>
    hasAny(roles, ['ADMIN', 'SUPERVISOR', 'TECHNICIAN']),
  // WorkOrdersService.isPrivileged: may start/block/complete a work order
  // without being its assignee, and may assign it to or take it from others
  actOnAnyWorkOrder: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // GET /work-orders/assignees: the restricted lookup (id/name/email of
  // assignable users only) behind the assignee picker and assignee names.
  // Same roles as actOnAnyWorkOrder, but kept separate: it is the permission
  // for reading that endpoint, not for acting on work orders.
  viewAssignees: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // POST/PATCH/DELETE /spare-parts
  manageSpareParts: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // POST /spare-parts/:id/restock, /adjust
  adjustStock: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // PATCH /notifications/:id/acknowledge
  acknowledgeAlert: (roles: Role[]) =>
    hasAny(roles, ['ADMIN', 'SUPERVISOR', 'TECHNICIAN']),
  // PATCH /notifications/:id/resolve
  resolveAlert: (roles: Role[]) =>
    hasAny(roles, ['ADMIN', 'SUPERVISOR', 'TECHNICIAN']),
  // GET /audit (the whole controller is role-gated, not just writes)
  viewAudit: (roles: Role[]) => hasAny(roles, ['ADMIN', 'SUPERVISOR']),
  // GET/POST/PATCH /users, PUT /users/:id/roles, POST /users/:id/reset-password
  // (the whole controller is role-gated)
  manageUsers: (roles: Role[]) => hasAny(roles, ['ADMIN']),
};
