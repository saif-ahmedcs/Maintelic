import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { ApiError, NetworkError, toUserMessage } from '../../lib/api/errors';
import { formatNumber } from '../../lib/format';
import { listWorkOrders } from '../work-orders/api';
import { deleteMaintenancePlan, type MaintenancePlan } from './api';

export interface DeletePlanDialogProps {
  open: boolean;
  onClose: () => void;
  plan: MaintenancePlan | null;
  onDeleted?: (plan: MaintenancePlan) => void;
  workOrdersHref?: string;
}

function deleteErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) {
      return 'Work orders raised from this plan still reference it, so it cannot be deleted. Work orders are kept as maintenance history.';
    }
    if (error.status === 404) {
      return 'This maintenance plan no longer exists. Close this dialog to refresh the list.';
    }
    return toUserMessage(error).message;
  }
  if (error instanceof NetworkError) return error.message;
  return 'Could not delete this maintenance plan. Try again.';
}

export function DeletePlanDialog({
  open,
  onClose,
  plan,
  onDeleted,
  workOrdersHref,
}: DeletePlanDialogProps) {
  const queryClient = useQueryClient();
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const workOrdersQuery = useQuery({
    queryKey: ['work-orders', 'plan-delete-check', plan?.id],
    queryFn: () => listWorkOrders({ maintenancePlanId: plan?.id, limit: 1 }),
    select: (page) => page.meta.total,
    enabled: open && Boolean(plan),
    gcTime: 0,
  });

  const workOrderCount = workOrdersQuery.data ?? 0;
  const checking = workOrdersQuery.isFetching;
  const blocked = workOrderCount > 0;

  const mutation = useMutation({
    mutationFn: (id: string) => deleteMaintenancePlan(id),
    onSuccess: () => {
      if (plan) onDeleted?.(plan);
      void queryClient.invalidateQueries({
        queryKey: ['maintenance-plans', 'list'],
      });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      closeAndReset();
    },
    onError: (error) => {
      setDeleteError(deleteErrorMessage(error));
      if (
        error instanceof ApiError &&
        (error.status === 404 || error.status === 409)
      ) {
        void queryClient.invalidateQueries({
          queryKey: ['maintenance-plans'],
        });
        void queryClient.invalidateQueries({
          queryKey: ['work-orders', 'plan-delete-check'],
        });
      }
    },
  });

  function closeAndReset() {
    setDeleteError(null);
    mutation.reset();
    onClose();
  }

  function handleClose() {
    if (mutation.isPending) return;
    closeAndReset();
  }

  return (
    <Dialog
      open={open}
      title={`Delete ${plan?.name ?? 'maintenance plan'}?`}
      onClose={handleClose}
      footer={
        <>
          <Button
            variant="ghost"
            disabled={mutation.isPending}
            onClick={handleClose}
          >
            Keep plan
          </Button>
          <Button
            loading={mutation.isPending}
            disabled={blocked || checking}
            onClick={() => plan && mutation.mutate(plan.id)}
          >
            Delete plan
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="font-display text-body font-normal text-text-silver">
          This permanently deletes {plan?.name} and its checklist tasks. This
          cannot be undone.
        </p>
        <p className="font-ui text-ui text-text-silver">
          Any open overdue-maintenance alert for this plan is resolved, and the
          deletion is recorded in the audit log.
        </p>

        {checking && !blocked && (
          <p
            role="status"
            className="font-display text-body font-normal text-text-silver"
          >
            Checking for work orders raised from this plan…
          </p>
        )}

        {blocked && (
          <p role="alert" className="font-ui text-ui text-accent-lavender">
            This plan cannot be deleted because {formatNumber(workOrderCount)}{' '}
            {workOrderCount === 1 ? 'work order was' : 'work orders were'}{' '}
            raised from it. Work orders are kept as maintenance history, so the
            plan has to stay. To stop it being scheduled, edit it and mark it
            inactive.
            {workOrdersHref && (
              <>
                {' '}
                <Link
                  to={workOrdersHref}
                  className="ui-link text-text-platinum"
                >
                  View work orders
                </Link>
              </>
            )}
          </p>
        )}

        {workOrdersQuery.isError && !blocked && (
          <p className="font-ui text-ui text-text-silver">
            Could not check for work orders raised from this plan. The server
            will refuse the delete if there are any.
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
