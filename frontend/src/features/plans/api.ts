import { z } from 'zod';
import { request, type QueryParams } from '../../lib/api/client';
import { paginated } from '../../lib/api/pagination';

export const maintenanceTaskSchema = z.object({
  id: z.string(),
  description: z.string(),
  orderIndex: z.number(),
});
export type MaintenanceTask = z.infer<typeof maintenanceTaskSchema>;

export const maintenancePlanSchema = z.object({
  id: z.string(),
  assetId: z.string(),
  name: z.string(),
  intervalDays: z.number(),
  lastCompletedAt: z.string().nullable(),
  nextDueAt: z.string().nullable(),
  active: z.boolean(),
});
export type MaintenancePlan = z.infer<typeof maintenancePlanSchema>;

// GET /maintenance-plans/:id
export const maintenancePlanDetailSchema = maintenancePlanSchema.extend({
  tasks: z.array(maintenanceTaskSchema).default([]),
});
export type MaintenancePlanDetail = z.infer<typeof maintenancePlanDetailSchema>;

export interface ListMaintenancePlansParams extends QueryParams {
  page?: number;
  limit?: number;
  assetId?: string;
  sortBy?: string;
  sortDir?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

/** GET /maintenance-plans/due */
export async function listDuePlans(params: ListMaintenancePlansParams = {}) {
  const data = await request<unknown>('/maintenance-plans/due', {
    query: params,
  });
  return paginated(maintenancePlanSchema).parse(data);
}

/** GET /maintenance-plans */
export async function listMaintenancePlans(
  params: ListMaintenancePlansParams = {},
) {
  const data = await request<unknown>('/maintenance-plans', {
    query: params,
  });
  return paginated(maintenancePlanSchema).parse(data);
}

/** GET /maintenance-plans/:id (includes the plan's ordered tasks) */
export async function getMaintenancePlan(
  id: string,
): Promise<MaintenancePlanDetail> {
  const data = await request<unknown>(`/maintenance-plans/${id}`);
  return maintenancePlanDetailSchema.parse(data);
}

export interface CreateMaintenancePlanInput {
  assetId: string;
  name: string;
  intervalDays: number;
  nextDueAt?: string;
  active?: boolean;
}

/** POST /maintenance-plans (ADMIN, SUPERVISOR) */
export async function createMaintenancePlan(
  input: CreateMaintenancePlanInput,
): Promise<MaintenancePlan> {
  const data = await request<unknown>('/maintenance-plans', {
    method: 'POST',
    body: input,
  });
  return maintenancePlanSchema.parse(data);
}

export interface UpdateMaintenancePlanInput {
  name?: string;
  intervalDays?: number;
  nextDueAt?: string;
  active?: boolean;
}

/** PATCH /maintenance-plans/:id (ADMIN, SUPERVISOR) */
export async function updateMaintenancePlan(
  id: string,
  input: UpdateMaintenancePlanInput,
): Promise<MaintenancePlan> {
  const data = await request<unknown>(`/maintenance-plans/${id}`, {
    method: 'PATCH',
    body: input,
  });
  return maintenancePlanSchema.parse(data);
}

/* DELETE /maintenance-plans/:id (ADMIN, SUPERVISOR) */
export async function deleteMaintenancePlan(id: string): Promise<void> {
  await request<void>(`/maintenance-plans/${id}`, { method: 'DELETE' });
}

export interface MaintenanceTaskInput {
  description: string;
}

/* POST /maintenance-plans/:planId/tasks (ADMIN, SUPERVISOR) */
export async function createMaintenanceTask(
  planId: string,
  input: MaintenanceTaskInput,
): Promise<MaintenanceTask> {
  const data = await request<unknown>(`/maintenance-plans/${planId}/tasks`, {
    method: 'POST',
    body: input,
  });
  return maintenanceTaskSchema.parse(data);
}

/* PATCH /maintenance-plans/:planId/tasks/:taskId (ADMIN, SUPERVISOR) */
export async function updateMaintenanceTask(
  planId: string,
  taskId: string,
  input: MaintenanceTaskInput,
): Promise<MaintenanceTask> {
  const data = await request<unknown>(
    `/maintenance-plans/${planId}/tasks/${taskId}`,
    { method: 'PATCH', body: input },
  );
  return maintenanceTaskSchema.parse(data);
}
