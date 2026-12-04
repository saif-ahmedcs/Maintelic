import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { EmptyState } from '../../design/EmptyState';
import { ErrorState } from '../../design/ErrorState';
import { Eyebrow } from '../../design/Eyebrow';
import { Field } from '../../design/Field';
import { Heading } from '../../design/Heading';
import { Pagination } from '../../design/Pagination';
import { Select, type SelectOption } from '../../design/Select';
import { Table, type TableColumn } from '../../design/Table';
import { ApiError, NetworkError, toUserMessage } from '../../lib/api/errors';
import { can } from '../../lib/auth/roles';
import { useSession } from '../../lib/auth/session';
import { deletePlant, listPlants, type Plant } from './api';
import { PlantFormDialog, type PlantSavedMode } from './PlantFormDialog';

const SORT_BY = 'plant.name';
const DEFAULT_SORT_DIR = 'ASC';

const SORT_DIR_OPTIONS: SelectOption[] = [
  { value: 'ASC', label: 'A to Z' },
  { value: 'DESC', label: 'Z to A' },
];

function loadErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return toUserMessage(error).message;
  if (error instanceof NetworkError) return error.message;
  return 'Could not load plants right now.';
}

function deleteErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return 'This plant still has locations assigned to it, so it cannot be deleted. Remove or reassign its locations first.';
    }
    if (error.status === 404) {
      return 'This plant no longer exists. Close this dialog to refresh the list.';
    }
    return toUserMessage(error).message;
  }
  if (error instanceof NetworkError) return error.message;
  return 'Could not delete this plant. Try again.';
}

export default function PlantsPage() {
  const queryClient = useQueryClient();
  const { user } = useSession();
  const canManage = can.managePlants(user?.roles ?? []);
  const [searchParams, setSearchParams] = useSearchParams();

  const [formTarget, setFormTarget] = useState<
    { plant: Plant | null } | undefined
  >();
  const [deleteTarget, setDeleteTarget] = useState<Plant | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const page = Number(searchParams.get('page')) || 1;
  const sortDir = searchParams.get('sortDir') ?? DEFAULT_SORT_DIR;

  function updateParams(
    patch: Record<string, string | undefined>,
    options: { resetPage?: boolean } = {},
  ) {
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
        if (options.resetPage) {
          next.delete('page');
        }
        return next;
      },
      { replace: true },
    );
  }

  const plantsQuery = useQuery({
    queryKey: ['plants', 'list', { page, sortDir }],
    queryFn: () =>
      listPlants({
        page,
        sortBy: SORT_BY,
        sortDir: sortDir as 'ASC' | 'DESC',
      }),
  });

  const plants = plantsQuery.data?.data ?? [];
  const meta = plantsQuery.data?.meta;

  useEffect(() => {
    if (!meta || plants.length > 0 || page <= 1) return;
    const lastPage = meta.totalPages;
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (lastPage > 1) {
          next.set('page', String(lastPage));
        } else {
          next.delete('page');
        }
        return next;
      },
      { replace: true },
    );
  }, [meta, plants.length, page, setSearchParams]);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deletePlant(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['plants'] });
      setNotice(`${deleteTarget?.name ?? 'Plant'} deleted.`);
      setDeleteTarget(null);
      setDeleteError(null);
    },
    onError: (error) => {
      setDeleteError(deleteErrorMessage(error));
      if (error instanceof ApiError && error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: ['plants'] });
      }
    },
  });

  function closeDeleteDialog() {
    if (deleteMutation.isPending) return;
    setDeleteTarget(null);
    setDeleteError(null);
  }

  function handleSaved(saved: Plant, mode: PlantSavedMode) {
    setNotice(`${saved.name} ${mode}.`);
  }

  const columns: TableColumn<Plant>[] = [
    { key: 'name', header: 'Name' },
    {
      key: 'address',
      header: 'Address',
      render: (row) => (
        <span className="text-text-silver">{row.address?.trim() || '—'}</span>
      ),
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: 'Actions',
            align: 'right' as const,
            render: (row: Plant) => (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  aria-label={`Edit ${row.name}`}
                  onClick={() => {
                    setNotice(null);
                    setFormTarget({ plant: row });
                  }}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Delete ${row.name}`}
                  onClick={() => {
                    setNotice(null);
                    setDeleteError(null);
                    setDeleteTarget(row);
                  }}
                >
                  Delete
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const isEmpty =
    !plantsQuery.isPending && !plantsQuery.isError && !meta?.total;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Eyebrow tone="silver" size="label">
          Administration
        </Eyebrow>
        <Heading level={1} scale="heading">
          Plants
        </Heading>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <Field label="Sort by name" className="w-44">
          <Select
            options={SORT_DIR_OPTIONS}
            value={sortDir}
            onChange={(value) => updateParams({ sortDir: value })}
          />
        </Field>

        {canManage && (
          <Button
            className="ml-auto"
            onClick={() => {
              setNotice(null);
              setFormTarget({ plant: null });
            }}
          >
            Add plant
          </Button>
        )}
      </div>

      {notice && (
        <p role="status" className="font-ui text-ui text-text-mist">
          {notice}
        </p>
      )}

      {plantsQuery.isError ? (
        <ErrorState
          error={loadErrorMessage(plantsQuery.error)}
          onRetry={() => plantsQuery.refetch()}
        />
      ) : isEmpty ? (
        <EmptyState
          title="No plants yet"
          body="Plants are the top level of your site hierarchy. Locations and assets are organized under them."
          action={
            canManage ? (
              <Button
                onClick={() => {
                  setNotice(null);
                  setFormTarget({ plant: null });
                }}
              >
                Add plant
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <Table
            columns={columns}
            rows={plants}
            loading={plantsQuery.isPending}
            empty="No plants on this page."
            rowKey={(row) => row.id}
          />

          {meta && (
            <Pagination
              meta={meta}
              onPageChange={(nextPage) =>
                updateParams({ page: String(nextPage) })
              }
            />
          )}
        </>
      )}

      <PlantFormDialog
        open={formTarget !== undefined}
        plant={formTarget?.plant ?? null}
        onClose={() => setFormTarget(undefined)}
        onSaved={handleSaved}
      />

      <Dialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.name ?? 'plant'}?`}
        onClose={closeDeleteDialog}
        footer={
          <>
            <Button variant="ghost" onClick={closeDeleteDialog}>
              Keep plant
            </Button>
            <Button
              loading={deleteMutation.isPending}
              onClick={() =>
                deleteTarget && deleteMutation.mutate(deleteTarget.id)
              }
            >
              Delete plant
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="font-display text-body font-normal text-text-silver">
            This permanently removes {deleteTarget?.name}. A plant that still
            has locations cannot be deleted. This cannot be undone.
          </p>
          {deleteError && (
            <p role="alert" className="font-ui text-ui text-accent-lavender">
              {deleteError}
            </p>
          )}
        </div>
      </Dialog>
    </div>
  );
}
