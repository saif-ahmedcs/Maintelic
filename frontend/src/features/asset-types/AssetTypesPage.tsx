import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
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
import { ApiError, NetworkError, toUserMessage } from '../../lib/api/errors';
import { can } from '../../lib/auth/roles';
import { useSession } from '../../lib/auth/session';
import { listAssetTypes, type AssetType } from './api';
import {
  AssetTypeFormDialog,
  type AssetTypeSavedMode,
} from './AssetTypeFormDialog';
import { DeleteAssetTypeDialog } from './DeleteAssetTypeDialog';

const SORT_BY = 'assetType.name';
const DEFAULT_SORT_DIR = 'ASC';

const SORT_DIR_OPTIONS: SelectOption[] = [
  { value: 'ASC', label: 'A to Z' },
  { value: 'DESC', label: 'Z to A' },
];

function loadErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return toUserMessage(error).message;
  if (error instanceof NetworkError) return error.message;
  return 'Could not load asset types right now.';
}

export default function AssetTypesPage() {
  const { user } = useSession();
  const canManage = can.manageAssetTypes(user?.roles ?? []);
  const [searchParams, setSearchParams] = useSearchParams();

  const [formTarget, setFormTarget] = useState<
    { assetType: AssetType | null } | undefined
  >();
  const [deleteTarget, setDeleteTarget] = useState<AssetType | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const page = Number(searchParams.get('page')) || 1;
  const sortDir = searchParams.get('sortDir') === 'DESC' ? 'DESC' : 'ASC';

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

  const assetTypesQuery = useQuery({
    queryKey: ['asset-types', 'list', { page, sortDir }],
    queryFn: () => listAssetTypes({ page, sortBy: SORT_BY, sortDir }),
  });

  const assetTypes = assetTypesQuery.data?.data ?? [];
  const meta = assetTypesQuery.data?.meta;

  useEffect(() => {
    if (!meta || assetTypes.length > 0 || page <= 1) return;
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
  }, [meta, assetTypes.length, page, setSearchParams]);

  function openCreate() {
    setNotice(null);
    setFormTarget({ assetType: null });
  }

  function handleSaved(saved: AssetType, mode: AssetTypeSavedMode) {
    setNotice(`${saved.name} ${mode}.`);
  }

  const columns: TableColumn<AssetType>[] = [
    { key: 'name', header: 'Name' },
    {
      key: 'category',
      header: 'Category',
      render: (row) => (
        <span className="text-text-silver">{row.category?.trim() || '—'}</span>
      ),
    },
    {
      key: 'assets',
      header: 'Assets',
      render: (row) => (
        <Link
          to={`/assets?assetTypeId=${encodeURIComponent(row.id)}`}
          aria-label={`View assets of type ${row.name}`}
          className="ui-link text-text-silver hover:text-text-platinum"
        >
          View assets
        </Link>
      ),
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: 'Actions',
            align: 'right' as const,
            render: (row: AssetType) => (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  aria-label={`Edit ${row.name}`}
                  onClick={() => {
                    setNotice(null);
                    setFormTarget({ assetType: row });
                  }}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Delete ${row.name}`}
                  onClick={() => {
                    setNotice(null);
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
    !assetTypesQuery.isPending && !assetTypesQuery.isError && !meta?.total;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Eyebrow tone="silver" size="label">
          Asset classification
        </Eyebrow>
        <Heading level={1} scale="heading">
          Asset types
        </Heading>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <Field label="Sort by name" className="w-44">
          <Select
            options={SORT_DIR_OPTIONS}
            value={sortDir}
            onChange={(value) =>
              updateParams({
                sortDir: value === DEFAULT_SORT_DIR ? undefined : value,
                page: undefined,
              })
            }
          />
        </Field>

        {canManage && (
          <Button className="ml-auto" onClick={openCreate}>
            Add asset type
          </Button>
        )}
      </div>

      {notice && (
        <p role="status" className="font-ui text-ui text-text-mist">
          {notice}
        </p>
      )}

      {assetTypesQuery.isError ? (
        <ErrorState
          error={loadErrorMessage(assetTypesQuery.error)}
          onRetry={() => assetTypesQuery.refetch()}
        />
      ) : isEmpty ? (
        <EmptyState
          title="No asset types yet"
          body="Every asset belongs to an asset type, such as a pump or a compressor. Add a type here before registering assets."
          action={
            canManage ? (
              <Button onClick={openCreate}>Add asset type</Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <Table
            columns={columns}
            rows={assetTypes}
            loading={assetTypesQuery.isPending}
            empty="No asset types on this page."
            rowKey={(row) => row.id}
          />

          {meta && (
            <Pagination
              meta={meta}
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
          <AssetTypeFormDialog
            open={formTarget !== undefined}
            assetType={formTarget?.assetType ?? null}
            onClose={() => setFormTarget(undefined)}
            onSaved={handleSaved}
          />

          <DeleteAssetTypeDialog
            open={Boolean(deleteTarget)}
            assetType={deleteTarget}
            onClose={() => setDeleteTarget(null)}
            onDeleted={(deleted) => setNotice(`${deleted.name} deleted.`)}
          />
        </>
      )}
    </div>
  );
}
