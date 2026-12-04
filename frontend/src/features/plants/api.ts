import { z } from 'zod';
import { request, type QueryParams } from '../../lib/api/client';
import { paginated } from '../../lib/api/pagination';

export const plantSchema = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string().nullable(),
});
export type Plant = z.infer<typeof plantSchema>;

export interface ListPlantsParams extends QueryParams {
  page?: number;
  limit?: number;
  sortBy?: string;
  sortDir?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

/** GET /plants */
export async function listPlants(params: ListPlantsParams = {}) {
  const data = await request<unknown>('/plants', { query: params });
  return paginated(plantSchema).parse(data);
}

export interface CreatePlantInput {
  name: string;
  address?: string;
}

/** POST /plants (ADMIN, SUPERVISOR) */
export async function createPlant(input: CreatePlantInput): Promise<Plant> {
  const data = await request<unknown>('/plants', {
    method: 'POST',
    body: input,
  });
  return plantSchema.parse(data);
}

export interface UpdatePlantInput {
  name?: string;
  address?: string | null;
}

/** PATCH /plants/:id (ADMIN, SUPERVISOR) */
export async function updatePlant(
  id: string,
  input: UpdatePlantInput,
): Promise<Plant> {
  const data = await request<unknown>(`/plants/${id}`, {
    method: 'PATCH',
    body: input,
  });
  return plantSchema.parse(data);
}

/* DELETE /plants/:id (ADMIN, SUPERVISOR). */
export async function deletePlant(id: string): Promise<void> {
  await request<void>(`/plants/${id}`, { method: 'DELETE' });
}
