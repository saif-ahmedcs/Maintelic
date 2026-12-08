import { z } from 'zod';
import { request, type QueryParams } from '../../lib/api/client';
import { paginated } from '../../lib/api/pagination';

export const assetStatusSchema = z.enum([
  'OPERATIONAL',
  'UNDER_MAINTENANCE',
  'CRITICAL',
  'DECOMMISSIONED',
]);
export type AssetStatus = z.infer<typeof assetStatusSchema>;

export const assetCriticalitySchema = z.enum([
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
]);
export type AssetCriticality = z.infer<typeof assetCriticalitySchema>;

export const assetSchema = z.object({
  id: z.string(),
  assetTypeId: z.string(),
  locationId: z.string(),
  tag: z.string(),
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  criticality: assetCriticalitySchema,
  status: assetStatusSchema,
  installedAt: z.string().nullable(),
});
export type Asset = z.infer<typeof assetSchema>;

export interface ListAssetsParams extends QueryParams {
  page?: number;
  limit?: number;
  status?: AssetStatus;
  search?: string;
  locationId?: string;
  assetTypeId?: string;
  sortBy?: string;
  sortDir?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

/** GET /assets */
export async function listAssets(params: ListAssetsParams = {}) {
  const data = await request<unknown>('/assets', { query: params });
  return paginated(assetSchema).parse(data);
}

const ALL_ASSETS_PAGE_SIZE = 100; // backend MAX_PAGE_SIZE

/**
 * Walks every page of GET /assets (for pickers and label lookups that need
 * the full fleet). The backend caps `limit` at 100, so a single request would
 * silently drop every asset past the first page.
 */
export async function listAllAssets(): Promise<Asset[]> {
  const query = {
    limit: ALL_ASSETS_PAGE_SIZE,
    sortBy: 'asset.tag',
    sortDir: 'ASC',
  } as const;
  const first = await listAssets({ ...query, page: 1 });
  const all = [...first.data];
  for (let page = 2; page <= first.meta.totalPages; page += 1) {
    const next = await listAssets({ ...query, page });
    all.push(...next.data);
  }
  return all;
}

/** GET /assets/:id */
export async function getAsset(id: string): Promise<Asset> {
  const data = await request<unknown>(`/assets/${id}`);
  return assetSchema.parse(data);
}

export const assetStateHistoryEntrySchema = z.object({
  id: z.string(),
  assetId: z.string(),
  previousStatus: assetStatusSchema,
  newStatus: assetStatusSchema,
  changedAt: z.string(),
  changedByUserId: z.string().nullable(),
  source: z.string(),
});
export type AssetStateHistoryEntry = z.infer<
  typeof assetStateHistoryEntrySchema
>;

export interface ListAssetHistoryParams extends QueryParams {
  page?: number;
  limit?: number;
}

/** GET /assets/:id/history */
export async function getAssetHistory(
  id: string,
  params: ListAssetHistoryParams = {},
) {
  const data = await request<unknown>(`/assets/${id}/history`, {
    query: params,
  });
  return paginated(assetStateHistoryEntrySchema).parse(data);
}

/** PATCH /assets/:id/status */
export async function updateAssetStatus(
  id: string,
  status: AssetStatus,
): Promise<Asset> {
  const data = await request<unknown>(`/assets/${id}/status`, {
    method: 'PATCH',
    body: { status },
  });
  return assetSchema.parse(data);
}

export interface CreateAssetInput {
  assetTypeId: string;
  locationId: string;
  tag: string;
  manufacturer?: string;
  model?: string;
  criticality?: AssetCriticality;
  installedAt?: string;
}

/** POST /assets */
export async function createAsset(input: CreateAssetInput): Promise<Asset> {
  const data = await request<unknown>('/assets', {
    method: 'POST',
    body: input,
  });
  return assetSchema.parse(data);
}

/* body of PATCH /assets/:id (UpdateAssetDto) */
export interface UpdateAssetInput {
  assetTypeId?: string;
  locationId?: string;
  tag?: string;
  manufacturer?: string | null;
  model?: string | null;
  criticality?: AssetCriticality;
  installedAt?: string;
}

/** PATCH /assets/:id (ADMIN, SUPERVISOR) */
export async function updateAsset(
  id: string,
  input: UpdateAssetInput,
): Promise<Asset> {
  const data = await request<unknown>(`/assets/${id}`, {
    method: 'PATCH',
    body: input,
  });
  return assetSchema.parse(data);
}
