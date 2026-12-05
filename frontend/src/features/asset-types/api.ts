import { z } from 'zod';
import { request, type QueryParams } from '../../lib/api/client';
import { paginated } from '../../lib/api/pagination';

export const assetTypeSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string().nullable(),
});
export type AssetType = z.infer<typeof assetTypeSchema>;

export interface ListAssetTypesParams extends QueryParams {
  page?: number;
  limit?: number;
  sortBy?: string;
  sortDir?: 'ASC' | 'DESC' | 'asc' | 'desc';
}

/** GET /asset-types */
export async function listAssetTypes(params: ListAssetTypesParams = {}) {
  const data = await request<unknown>('/asset-types', { query: params });
  return paginated(assetTypeSchema).parse(data);
}

export interface CreateAssetTypeInput {
  name: string;
  category?: string;
}

/** POST /asset-types (ADMIN, SUPERVISOR) */
export async function createAssetType(
  input: CreateAssetTypeInput,
): Promise<AssetType> {
  const data = await request<unknown>('/asset-types', {
    method: 'POST',
    body: input,
  });
  return assetTypeSchema.parse(data);
}

export interface UpdateAssetTypeInput {
  name?: string;
  category?: string | null;
}

/** PATCH /asset-types/:id (ADMIN, SUPERVISOR) */
export async function updateAssetType(
  id: string,
  input: UpdateAssetTypeInput,
): Promise<AssetType> {
  const data = await request<unknown>(`/asset-types/${id}`, {
    method: 'PATCH',
    body: input,
  });
  return assetTypeSchema.parse(data);
}

/* DELETE /asset-types/:id (ADMIN, SUPERVISOR) */
export async function deleteAssetType(id: string): Promise<void> {
  await request<void>(`/asset-types/${id}`, { method: 'DELETE' });
}
