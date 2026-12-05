import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { ApiError, NetworkError, toUserMessage } from '../../lib/api/errors';
import { formatNumber } from '../../lib/format';
import { deleteAssetType, type AssetType } from './api';
import { useAssetTypeUsage } from './useAssetTypeUsage';

export interface DeleteAssetTypeDialogProps {
  open: boolean;
  onClose: () => void;
  assetType: AssetType | null;
  onDeleted?: (assetType: AssetType) => void;
}

function deleteErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return 'Assets still use this type, so it cannot be deleted. Reassign or remove those assets first.';
    }
    if (error.status === 404) {
      return 'This asset type no longer exists. Close this dialog to refresh the list.';
    }
    return toUserMessage(error).message;
  }
  if (error instanceof NetworkError) return error.message;
  return 'Could not delete this asset type. Try again.';
}

export function DeleteAssetTypeDialog({
  open,
  onClose,
  assetType,
  onDeleted,
}: DeleteAssetTypeDialogProps) {
  const queryClient = useQueryClient();
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const usageQuery = useAssetTypeUsage(assetType?.id, open);
  const assetCount = usageQuery.data ?? 0;
  const checking = usageQuery.isFetching;
  const blocked = assetCount > 0;

  const mutation = useMutation({
    mutationFn: (id: string) => deleteAssetType(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['asset-types'] });
      if (assetType) onDeleted?.(assetType);
      handleClose();
    },
    onError: (error) => {
      setDeleteError(deleteErrorMessage(error));
      if (
        error instanceof ApiError &&
        (error.status === 404 || error.status === 409)
      ) {
        void queryClient.invalidateQueries({ queryKey: ['asset-types'] });
      }
    },
  });

  function handleClose() {
    if (mutation.isPending) return;
    setDeleteError(null);
    mutation.reset();
    onClose();
  }

  return (
    <Dialog
      open={open}
      title={`Delete ${assetType?.name ?? 'asset type'}?`}
      onClose={handleClose}
      footer={
        <>
          <Button variant="ghost" onClick={handleClose}>
            Keep asset type
          </Button>
          <Button
            loading={mutation.isPending}
            disabled={blocked || checking}
            onClick={() => assetType && mutation.mutate(assetType.id)}
          >
            Delete asset type
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="font-display text-body font-normal text-text-silver">
          This permanently removes {assetType?.name} from the asset type list.
          This cannot be undone.
        </p>

        {checking && !blocked && (
          <p
            role="status"
            className="font-display text-body font-normal text-text-silver"
          >
            Checking which assets use this type…
          </p>
        )}

        {blocked && assetType && (
          <p role="alert" className="font-ui text-ui text-accent-lavender">
            This asset type cannot be deleted while {formatNumber(assetCount)}{' '}
            {assetCount === 1 ? 'asset uses' : 'assets use'} it. Reassign or
            remove {assetCount === 1 ? 'it' : 'them'} first.{' '}
            <Link
              to={`/assets?assetTypeId=${encodeURIComponent(assetType.id)}`}
              className="ui-link text-text-platinum"
            >
              View assets
            </Link>
          </p>
        )}

        {usageQuery.isError && !blocked && (
          <p className="font-ui text-ui text-text-silver">
            Could not check which assets use this type. The server will refuse
            the delete if any do.
          </p>
        )}

        {deleteError && (
          <p role="alert" className="font-ui text-ui text-accent-lavender">
            {deleteError}
          </p>
        )}
      </div>
    </Dialog>
  );
}
