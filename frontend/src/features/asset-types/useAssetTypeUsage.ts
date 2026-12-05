import { useQuery } from '@tanstack/react-query';
import { listAssets } from '../assets/api';

export function useAssetTypeUsage(
  assetTypeId: string | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ['asset-types', 'usage', assetTypeId],
    queryFn: () => listAssets({ assetTypeId, limit: 1 }),
    select: (page) => page.meta.total,
    enabled: enabled && Boolean(assetTypeId),
    gcTime: 0,
  });
}
