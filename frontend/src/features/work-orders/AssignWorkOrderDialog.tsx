import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { Select, type SelectOption } from '../../design/Select';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import { useUserDirectory } from '../users/useUserDirectory';
import { assignWorkOrder, type WorkOrder } from './api';

export interface AssignWorkOrderDialogProps {
  open: boolean;
  onClose: () => void;
  workOrderId: string;
  currentAssigneeId: string | null;
  onAssigned: (workOrder: WorkOrder) => void;
  onConflict?: () => void;
}

export function AssignWorkOrderDialog({
  open,
  onClose,
  workOrderId,
  currentAssigneeId,
  onAssigned,
  onConflict,
}: AssignWorkOrderDialogProps) {
  const queryClient = useQueryClient();
  const [assigneeId, setAssigneeId] = useState('');
  const [assigneeError, setAssigneeError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const directoryQuery = useUserDirectory(open);

  const assigneeOptions: SelectOption[] = (directoryQuery.data ?? [])
    .filter((entry) => entry.assignable)
    .map((entry) => ({
      value: entry.id,
      label: `${entry.name?.trim() || entry.email}${
        entry.id === currentAssigneeId ? ' (current)' : ''
      }`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const mutation = useMutation({
    mutationFn: (userId: string) => assignWorkOrder(workOrderId, userId),
    onSuccess: (workOrder) => {
      handleClose();
      onAssigned(workOrder);
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        setFormError(toUserMessage(error).message);
        if (error.status === 409) {
          void queryClient.invalidateQueries({ queryKey: ['users', 'list'] });
          onConflict?.();
        }
      } else {
        setFormError('Could not assign this work order. Try again.');
      }
    },
  });

  function handleClose() {
    setAssigneeId('');
    setAssigneeError(null);
    setFormError(null);
    mutation.reset();
    onClose();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!assigneeId) {
      setAssigneeError('Select a user');
      setFormError(null);
      return;
    }

    setAssigneeError(null);
    setFormError(null);
    mutation.mutate(assigneeId);
  }

  return (
    <Dialog
      open={open}
      title={currentAssigneeId ? 'Reassign work order' : 'Assign work order'}
      onClose={handleClose}
    >
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        {directoryQuery.isError && (
          <div role="alert" className="flex flex-col gap-2">
            <p className="font-ui text-ui text-accent-lavender">
              Could not load users.
            </p>
            <div>
              <Button
                type="button"
                variant="ghost"
                onClick={() => void directoryQuery.refetch()}
              >
                Retry loading users
              </Button>
            </div>
          </div>
        )}

        <Field
          label="Assignee"
          error={assigneeError ?? undefined}
          hint={
            directoryQuery.isSuccess && assigneeOptions.length === 0
              ? 'No active admin, supervisor or technician accounts found.'
              : undefined
          }
        >
          <Select
            searchable
            options={assigneeOptions}
            value={assigneeId}
            placeholder={
              directoryQuery.isPending ? 'Loading users…' : 'Search users'
            }
            disabled={directoryQuery.isPending}
            onChange={(value) => {
              setAssigneeId(value);
              setAssigneeError(null);
              setFormError(null);
            }}
          />
        </Field>

        {formError && (
          <p role="alert" className="font-ui text-ui text-accent-lavender">
            {formError}
          </p>
        )}

        <div className="flex items-center justify-end gap-3">
          <Button type="button" variant="ghost" onClick={handleClose}>
            Cancel
          </Button>
          <Button type="submit" loading={mutation.isPending}>
            Save assignee
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
