import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../../design/Button';
import { EmptyState } from '../../design/EmptyState';
import { ErrorState } from '../../design/ErrorState';
import { Eyebrow } from '../../design/Eyebrow';
import { Field } from '../../design/Field';
import { Heading } from '../../design/Heading';
import { Pagination } from '../../design/Pagination';
import { Select, type SelectOption } from '../../design/Select';
import { Table, type TableColumn } from '../../design/Table';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import { can } from '../../lib/auth/roles';
import { useSession } from '../../lib/auth/session';
import { formatNumber } from '../../lib/format';
import { listAllPlants, type Plant } from '../plants/api';
import { listAllLocations, type Location } from './api';
import { CreateLocationDialog } from './CreateLocationDialog';
import { DeleteLocationDialog } from './DeleteLocationDialog';
import { EditLocationDialog } from './EditLocationDialog';
import {
  buildLocationRows,
  childrenByParent,
  type LocationRow,
} from './locationTree';

const PAGE_SIZE = 20;
const MAX_INDENT_LEVELS = 6;
const INDENT_REM_PER_LEVEL = 1.25;

function errorMessage(error: unknown): string {
  return error instanceof ApiError
    ? toUserMessage(error).message
    : 'Could not load locations right now.';
}

export default function LocationsPage() {
  const { user } = useSession();
  const canManage = can.manageLocations(user?.roles ?? []);
  const [searchParams, setSearchParams] = useSearchParams();

  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Location | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Location | null>(null);
  const [search, setSearch] = useState('');

  const requestedPlantId = searchParams.get('plant') ?? '';
  const requestedPage = Number(searchParams.get('page')) || 1;

  function updateParams(patch: Record<string, string | undefined>) {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(patch)) {
          if (value) {
            next.set(key, value);
          } else {
            next.delete(key);
          }
        }
        return next;
      },
      { replace: true },
    );
  }

  const locationsQuery = useQuery({
    queryKey: ['locations', 'all'],
    queryFn: listAllLocations,
  });
  const plantsQuery = useQuery({
    queryKey: ['plants', 'all'],
    queryFn: listAllPlants,
  });

  const plants: Plant[] = useMemo(
    () => plantsQuery.data ?? [],
    [plantsQuery.data],
  );
  const locations: Location[] = useMemo(
    () => locationsQuery.data ?? [],
    [locationsQuery.data],
  );

  const plantById = useMemo(
    () => new Map(plants.map((plant) => [plant.id, plant])),
    [plants],
  );
  const locationById = useMemo(
    () => new Map(locations.map((location) => [location.id, location])),
    [locations],
  );
  const subLocations = useMemo(() => childrenByParent(locations), [locations]);

  const plantNameById = useMemo(
    () => new Map(plants.map((plant) => [plant.id, plant.name])),
    [plants],
  );
  const allRows = useMemo(
    () => buildLocationRows(locations, plantNameById),
    [locations, plantNameById],
  );

  // A stale ?plant= (deleted plant, hand-edited URL) falls back to all plants.
  const plantFilter = plantById.has(requestedPlantId) ? requestedPlantId : '';
  const needle = search.trim().toLowerCase();

  const rows: LocationRow[] = useMemo(
    () =>
      allRows.filter(
        ({ location }) =>
          (!plantFilter || location.plantId === plantFilter) &&
          (!needle || location.name.toLowerCase().includes(needle)),
      ),
    [allRows, plantFilter, needle],
  );

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.min(Math.max(requestedPage, 1), totalPages);
  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const plantFilterOptions: SelectOption[] = useMemo(
    () => [
      { value: '', label: 'All plants' },
      ...plants.map((plant) => ({ value: plant.id, label: plant.name })),
    ],
    [plants],
  );

  const isPending = locationsQuery.isPending || plantsQuery.isPending;
  const loadError = locationsQuery.error ?? plantsQuery.error;
  const noPlants = !isPending && !loadError && plants.length === 0;
  const filtered = Boolean(plantFilter || needle);

  const columns: TableColumn<LocationRow>[] = [
    {
      key: 'name',
      header: 'Name',
      render: ({ location, depth }) => (
        <span
          style={{
            paddingLeft: `${Math.min(depth, MAX_INDENT_LEVELS) * INDENT_REM_PER_LEVEL}rem`,
          }}
        >
          {location.name}
        </span>
      ),
    },
    {
      key: 'plant',
      header: 'Plant',
      render: ({ location }) => {
        const plant = plantById.get(location.plantId);
        if (!plant) return '—';
        return (
          <div className="flex flex-col">
            <span>{plant.name}</span>
            {plant.address && (
              <span className="font-ui text-ui text-text-silver">
                {plant.address}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'parent',
      header: 'Parent',
      render: ({ location }) =>
        location.parentLocationId
          ? (locationById.get(location.parentLocationId)?.name ?? '—')
          : '—',
    },
    {
      key: 'subLocations',
      header: 'Sub-locations',
      align: 'right',
      render: ({ location }) =>
        formatNumber(subLocations.get(location.id)?.length ?? 0),
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: 'Actions',
            align: 'right' as const,
            render: ({ location }: LocationRow) => (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  aria-label={`Edit ${location.name}`}
                  onClick={() => setEditTarget(location)}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Delete ${location.name}`}
                  onClick={() => setDeleteTarget(location)}
                >
                  Delete
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const emptyMessage = filtered
    ? 'No locations match these filters.'
    : 'No locations yet. Add one to start placing assets.';

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Eyebrow tone="silver" size="label">
          Plant structure
        </Eyebrow>
        <Heading level={1} scale="heading">
          Locations
        </Heading>
      </div>

      {loadError ? (
        <ErrorState
          error={errorMessage(loadError)}
          onRetry={() => {
            void locationsQuery.refetch();
            void plantsQuery.refetch();
          }}
        />
      ) : noPlants ? (
        <EmptyState
          title="No plants yet"
          body="Every location belongs to a plant. Create a plant first, then add its locations here."
        />
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-4">
              <Field label="Plant" className="w-56">
                <Select
                  options={plantFilterOptions}
                  value={plantFilter}
                  onChange={(value) =>
                    updateParams({ plant: value || undefined, page: undefined })
                  }
                  disabled={isPending}
                />
              </Field>

              <Field label="Search" className="w-56">
                <input
                  type="search"
                  placeholder="Location name"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    updateParams({ page: undefined });
                  }}
                />
              </Field>
            </div>

            {canManage && (
              <Button
                className="ml-auto"
                disabled={isPending}
                onClick={() => setCreateOpen(true)}
              >
                Add location
              </Button>
            )}
          </div>

          <Table
            columns={columns}
            rows={pageRows}
            loading={isPending}
            empty={emptyMessage}
            rowKey={({ location }) => location.id}
          />

          {!isPending && rows.length > 0 && (
            <Pagination
              meta={{
                page,
                limit: PAGE_SIZE,
                total: rows.length,
                totalPages,
              }}
              onPageChange={(nextPage) =>
                updateParams({
                  page: nextPage > 1 ? String(nextPage) : undefined,
                })
              }
            />
          )}
        </>
      )}

      {canManage && (
        <>
          <CreateLocationDialog
            open={createOpen}
            onClose={() => setCreateOpen(false)}
            plants={plants}
            locations={locations}
            defaultPlantId={plantFilter || undefined}
          />

          <EditLocationDialog
            open={Boolean(editTarget)}
            onClose={() => setEditTarget(null)}
            location={editTarget}
            plants={plants}
            locations={locations}
          />

          <DeleteLocationDialog
            open={Boolean(deleteTarget)}
            onClose={() => setDeleteTarget(null)}
            location={deleteTarget}
            subLocationCount={
              deleteTarget
                ? (subLocations.get(deleteTarget.id)?.length ?? 0)
                : 0
            }
          />
        </>
      )}
    </div>
  );
}
