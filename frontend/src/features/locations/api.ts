import { z } from 'zod';
import { request, type QueryParams } from '../../lib/api/client';
import { paginated } from '../../lib/api/pagination';

export const locationSchema = z.object({
  id: z.string(),
  plantId: z.string(),
  name: z.string(),
  parentLocationId: z.string().nullable(),
});
export type Location = z.infer<typeof locationSchema>;

export interface ListLocationsParams extends QueryParams {
  page?: number;
  limit?: number;
  sortBy?: string;
  sortDir?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

/** GET /locations */
export async function listLocations(params: ListLocationsParams = {}) {
  const data = await request<unknown>('/locations', { query: params });
  return paginated(locationSchema).parse(data);
}

const ALL_LOCATIONS_PAGE_SIZE = 100;

export async function listAllLocations(): Promise<Location[]> {
  const query = {
    limit: ALL_LOCATIONS_PAGE_SIZE,
    sortBy: 'location.name',
    sortDir: 'ASC',
  } as const;
  const first = await listLocations({ ...query, page: 1 });
  const all = [...first.data];
  for (let page = 2; page <= first.meta.totalPages; page += 1) {
    const next = await listLocations({ ...query, page });
    all.push(...next.data);
  }
  return all;
}

export interface CreateLocationInput {
  plantId: string;
  name: string;
  parentLocationId?: string;
}

/** POST /locations (ADMIN, SUPERVISOR) */
export async function createLocation(
  input: CreateLocationInput,
): Promise<Location> {
  const data = await request<unknown>('/locations', {
    method: 'POST',
    body: input,
  });
  return locationSchema.parse(data);
}

export interface UpdateLocationInput {
  name?: string;
  parentLocationId?: string | null;
}

/* PATCH /locations/:id (ADMIN, SUPERVISOR). */
export async function updateLocation(
  id: string,
  input: UpdateLocationInput,
): Promise<Location> {
  const data = await request<unknown>(`/locations/${id}`, {
    method: 'PATCH',
    body: input,
  });
  return locationSchema.parse(data);
}

/** DELETE /locations/:id (ADMIN, SUPERVISOR) */
export async function deleteLocation(id: string): Promise<void> {
  await request<void>(`/locations/${id}`, { method: 'DELETE' });
}
