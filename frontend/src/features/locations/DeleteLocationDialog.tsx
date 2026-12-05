import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import { formatNumber } from '../../lib/format';
import { listAssets } from '../assets/api';
import { deleteLocation, type Location } from './api';

export interface DeleteLocationDialogProps {
  open: boolean;
  onClose: () => void;
  location: Location | null;
  /** Number of locations nested directly under this one. */
  subLocationCount: number;
}

function plural(count: number, singular: string, pluralForm: string) {
  return `${formatNumber(count)} ${count === 1 ? singular : pluralForm}`;
}

export function DeleteLocationDialog({
  open,
  onClose,
  location,
  subLocationCount,
}: DeleteLocationDialogProps) {
  const queryClient = useQueryClient();
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const assetsQuery = useQuery({
    queryKey: ['locations', 'delete-check', location?.id, 'assets'],
    queryFn: () => listAssets({ locationId: location?.id, limit: 1 }),
    enabled: open && Boolean(location),
    gcTime: 0,
  });

  const assetCount = assetsQuery.data?.meta.total ?? 0;
  const checking = assetsQuery.isFetching;
  const blocked = subLocationCount > 0 || assetCount > 0;

  const mutation = useMutation({
    mutationFn: (id: string) => deleteLocation(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['locations'] });
      handleClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setDeleteError(
          'This location still has sub-locations or assets. Move or remove them, then try again.',
        );
        void queryClient.invalidateQueries({ queryKey: ['locations'] });
      } else if (error instanceof ApiError && error.status === 404) {
        setDeleteError('This location no longer exists.');
        void queryClient.invalidateQueries({ queryKey: ['locations'] });
      } else {
        setDeleteError(
          error instanceof ApiError
            ? toUserMessage(error).message
            : 'Could not delete this location. Try again.',
        );
      }
    },
  });

  function handleClose() {
    setDeleteError(null);
    mutation.reset();
    onClose();
  }

  const blockers: string[] = [];
  if (subLocationCount > 0) {
    blockers.push(plural(subLocationCount, 'sub-location', 'sub-locations'));
  }
  if (assetCount > 0) {
    blockers.push(plural(assetCount, 'asset', 'assets'));
  }

  return (
    <Dialog
      open={open}
      title={`Delete ${location?.name ?? ''}?`}
      onClose={handleClose}
      footer={
        <>
          <Button variant="ghost" onClick={handleClose}>
            Keep location
          </Button>
          <Button
            loading={mutation.isPending}
            disabled={blocked || checking}
            onClick={() => location && mutation.mutate(location.id)}
          >
            Delete location
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="font-display text-body font-normal text-text-silver">
          This removes {location?.name} from its plant. This cannot be undone.
        </p>

        {checking && !blocked && (
          <p
            role="status"
            className="font-display text-body font-normal text-text-silver"
          >
            Checking for assets at this location…
          </p>
        )}

        {blocked && (
          <p role="alert" className="font-ui text-ui text-accent-lavender">
            This location cannot be deleted while it still has{' '}
            {blockers.join(' and ')}. Move or remove{' '}
            {blockers.length > 1 ? 'them' : 'it'} first.
          </p>
        )}

        {assetsQuery.isError && !blocked && (
          <p className="font-ui text-ui text-text-silver">
            Could not check for assets here. The server will refuse the delete
            if any are assigned.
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
