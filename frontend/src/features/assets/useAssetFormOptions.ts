import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SelectOption } from '../../design/Select';
import { listAssetTypes, type AssetType } from '../asset-types/api';
import { listAllLocations } from '../locations/api';
import { listAllPlants } from '../plants/api';

const REFERENCE_STALE_TIME = 5 * 60_000;
const PAGE_SIZE = 100;

export type ReferenceDataStatus = 'loading' | 'error' | 'ready';

export interface AssetFormOptions {
  assetTypeOptions: SelectOption[];
  locationOptions: SelectOption[];
  plantNameByLocationId: ReadonlyMap<string, string>;
  status: ReferenceDataStatus;
}

async function listAllAssetTypes(): Promise<AssetType[]> {
  const query = {
    limit: PAGE_SIZE,
    sortBy: 'assetType.name',
    sortDir: 'ASC',
  } as const;
  const first = await listAssetTypes({ ...query, page: 1 });
  const all = [...first.data];
  for (let page = 2; page <= first.meta.totalPages; page += 1) {
    const next = await listAssetTypes({ ...query, page });
    all.push(...next.data);
  }
  return all;
}

export function useAssetFormOptions(enabled: boolean): AssetFormOptions {
  const assetTypesQuery = useQuery({
    queryKey: ['asset-types', 'all'],
    queryFn: listAllAssetTypes,
    staleTime: REFERENCE_STALE_TIME,
    enabled,
  });
  const locationsQuery = useQuery({
    queryKey: ['locations', 'all'],
    queryFn: listAllLocations,
    staleTime: REFERENCE_STALE_TIME,
    enabled,
  });
  const plantsQuery = useQuery({
    queryKey: ['plants', 'all'],
    queryFn: listAllPlants,
    staleTime: REFERENCE_STALE_TIME,
    enabled,
  });

  const assetTypeOptions = useMemo<SelectOption[]>(
    () =>
      (assetTypesQuery.data ?? []).map((type) => ({
        value: type.id,
        label: type.category ? `${type.name} (${type.category})` : type.name,
      })),
    [assetTypesQuery.data],
  );

  const { locationOptions, plantNameByLocationId } = useMemo(() => {
    const plants = plantsQuery.data ?? [];
    const plantNameById = new Map(
      plants.map((plant) => [plant.id, plant.name]),
    );
    const showPlant = plants.length > 1;

    const names = new Map<string, string>();
    const options: SelectOption[] = [];
    for (const location of locationsQuery.data ?? []) {
      const plantName = plantNameById.get(location.plantId);
      if (plantName) names.set(location.id, plantName);
      options.push({
        value: location.id,
        label:
          showPlant && plantName
            ? `${location.name} (${plantName})`
            : location.name,
      });
    }
    return { locationOptions: options, plantNameByLocationId: names };
  }, [locationsQuery.data, plantsQuery.data]);

  const status: ReferenceDataStatus =
    assetTypesQuery.isError || locationsQuery.isError
      ? 'error'
      : assetTypesQuery.isPending || locationsQuery.isPending
        ? 'loading'
        : 'ready';

  return { assetTypeOptions, locationOptions, plantNameByLocationId, status };
}
