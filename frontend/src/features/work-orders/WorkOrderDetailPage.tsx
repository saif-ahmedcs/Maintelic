import { useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { EmptyState } from '../../design/EmptyState';
import { ErrorState } from '../../design/ErrorState';
import { Eyebrow } from '../../design/Eyebrow';
import { Field } from '../../design/Field';
import { Panel } from '../../design/Panel';
import { Skeleton } from '../../design/Skeleton';
import { StatusTag } from '../../design/StatusTag';
import { Surface } from '../../design/Surface';
import { Table, type TableColumn } from '../../design/Table';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import { can } from '../../lib/auth/roles';
import { useSession } from '../../lib/auth/session';
import { formatDateTime } from '../../lib/format';
import { getAsset } from '../assets/api';
import { getSparePart } from '../spare-parts/api';
import { useUserDirectory } from '../users/useUserDirectory';
import {
  assignWorkOrder,
  blockWorkOrder,
  cancelWorkOrder,
  getWorkOrder,
  startWorkOrder,
  type WorkOrderPart,
} from './api';
import { AssignWorkOrderDialog } from './AssignWorkOrderDialog';
import { CompleteWorkOrderDialog } from './CompleteWorkOrderDialog';
import {
  actionLabel,
  canPerformAction,
  canPickAssignee,
  nextActions,
  type WorkOrderAction,
} from './transitions';

const blockReasonSchema = z
  .string()
  .trim()
  .min(3, 'Reason must be at least 3 characters')
  .max(500, 'Reason must be 500 characters or fewer');

function workOrderReference(id: string): string {
  return `#${id.slice(0, 8).toUpperCase()}`;
}

function toTitleCase(value: string): string {
  return value.charAt(0) + value.slice(1).toLowerCase();
}

function errorMessage(error: unknown): string {
  return error instanceof ApiError
    ? toUserMessage(error).message
    : 'Could not load this right now.';
}

const TIMELINE_FIELDS: {
  key: 'openedAt' | 'assignedAt' | 'startedAt' | 'completedAt' | 'cancelledAt';
  label: string;
}[] = [
  { key: 'openedAt', label: 'Opened' },
  { key: 'assignedAt', label: 'Assigned' },
  { key: 'startedAt', label: 'Started' },
  { key: 'completedAt', label: 'Completed' },
  { key: 'cancelledAt', label: 'Cancelled' },
];

function SparePartNameCell({ sparePartId }: { sparePartId: string }) {
  const { data, isPending } = useQuery({
    queryKey: ['spare-parts', 'detail', sparePartId],
    queryFn: () => getSparePart(sparePartId),
    staleTime: 5 * 60_000,
  });

  if (isPending) {
    return (
      <span
        className="inline-block h-4 w-20 animate-pulse rounded-small bg-surface-abyss"
        aria-hidden="true"
      />
    );
  }

  return <>{data?.name ?? '—'}</>;
}

function AssigneeName({ userId }: { userId: string }) {
  const { user: sessionUser } = useSession();
  const isSelf = sessionUser?.id === userId;
  const canLookUp = !isSelf && can.viewAssignees(sessionUser?.roles ?? []);

  const { data: directory, isLoading } = useUserDirectory(canLookUp);
  const data = directory?.find((entry) => entry.id === userId);

  if (isSelf) {
    return <>{sessionUser?.name?.trim() || 'You'}</>;
  }

  if (isLoading) {
    return (
      <span
        className="inline-block h-4 w-20 animate-pulse rounded-small bg-surface-abyss align-middle"
        role="status"
        aria-label="Loading assignee"
      />
    );
  }

  if (!data) return <>Name unavailable</>;
  return <>{data.name?.trim() || 'Unnamed user'}</>;
}

export default function WorkOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { user } = useSession();
  const roles = user?.roles ?? [];

  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [confirmingBlock, setConfirmingBlock] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [blockReason, setBlockReason] = useState('');
  const [blockReasonError, setBlockReasonError] = useState<string | null>(null);
  const blockReasonRef = useRef<HTMLTextAreaElement>(null);
  const showCreatedBanner = Boolean(
    (location.state as { created?: boolean } | null)?.created,
  );

  const workOrderQuery = useQuery({
    queryKey: ['work-orders', 'detail', id],
    queryFn: () => getWorkOrder(id as string),
    enabled: Boolean(id),
  });

  const workOrder = workOrderQuery.data;

  const assetQuery = useQuery({
    queryKey: ['assets', 'detail', workOrder?.assetId],
    queryFn: () => getAsset(workOrder?.assetId as string),
    enabled: Boolean(workOrder),
  });

  function invalidateAfterTransition() {
    void queryClient.invalidateQueries({
      queryKey: ['work-orders', 'detail', id],
    });
    void queryClient.invalidateQueries({ queryKey: ['work-orders', 'list'] });
    if (workOrder) {
      void queryClient.invalidateQueries({
        queryKey: ['assets', 'detail', workOrder.assetId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['assets', 'history', workOrder.assetId],
      });
    }
  }

  function handleTransitionError(error: unknown) {
    if (error instanceof ApiError && error.status === 409) {
      setActionError(toUserMessage(error).message);
      void queryClient.invalidateQueries({
        queryKey: ['work-orders', 'detail', id],
      });
      return;
    }
    setActionError(
      error instanceof ApiError
        ? toUserMessage(error).message
        : 'Could not update this work order. Try again.',
    );
  }

  const assignMutation = useMutation({
    mutationFn: () => assignWorkOrder(id as string),
    onSuccess: () => {
      setActionError(null);
      invalidateAfterTransition();
    },
    onError: handleTransitionError,
  });

  const startMutation = useMutation({
    mutationFn: () => startWorkOrder(id as string),
    onSuccess: () => {
      setActionError(null);
      invalidateAfterTransition();
    },
    onError: handleTransitionError,
  });

  const cancelMutation = useMutation({
    mutationFn: () => cancelWorkOrder(id as string),
    onSuccess: () => {
      setActionError(null);
      setConfirmingCancel(false);
      invalidateAfterTransition();
    },
    onError: (error) => {
      setConfirmingCancel(false);
      handleTransitionError(error);
    },
  });

  function closeBlockDialog() {
    setConfirmingBlock(false);
    setBlockReason('');
    setBlockReasonError(null);
  }

  const blockMutation = useMutation({
    mutationFn: (reason: string) => blockWorkOrder(id as string, reason),
    onSuccess: () => {
      setActionError(null);
      closeBlockDialog();
      invalidateAfterTransition();
    },
    onError: (error) => {
      closeBlockDialog();
      handleTransitionError(error);
    },
  });

  function handleBlockSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const result = blockReasonSchema.safeParse(blockReason);
    if (!result.success) {
      setBlockReasonError(
        result.error.issues[0]?.message ?? 'Reason is required',
      );
      blockReasonRef.current?.focus();
      return;
    }

    setBlockReasonError(null);
    blockMutation.mutate(result.data);
  }

  const mutationForAction: Record<
    WorkOrderAction,
    { isPending: boolean; run: () => void }
  > = {
    assign: {
      isPending: assignMutation.isPending,
      run: () => assignMutation.mutate(),
    },
    start: {
      isPending: startMutation.isPending,
      run: () => startMutation.mutate(),
    },
    complete: {
      isPending: false,
      run: () => setCompleting(true),
    },
    block: {
      isPending: blockMutation.isPending,
      run: () => setConfirmingBlock(true),
    },
    cancel: {
      isPending: cancelMutation.isPending,
      run: () => setConfirmingCancel(true),
    },
  };

  if (workOrderQuery.isPending) {
    return (
      <div className="flex flex-col gap-8">
        <Surface tone="kelp">
          <Skeleton lines={3} height={20} />
        </Surface>
      </div>
    );
  }

  if (workOrderQuery.isError) {
    if (
      workOrderQuery.error instanceof ApiError &&
      workOrderQuery.error.status === 404
    ) {
      return (
        <EmptyState
          title="Work order not found"
          body="This work order doesn't exist or may have been removed."
          action={
            <Button variant="primary" onClick={() => navigate('/work-orders')}>
              Back to work orders
            </Button>
          }
        />
      );
    }

    return (
      <ErrorState
        error={errorMessage(workOrderQuery.error)}
        onRetry={() => workOrderQuery.refetch()}
      />
    );
  }

  if (!workOrder) return null;

  const reference = workOrderReference(workOrder.id);
  const actions = nextActions[workOrder.status].filter((action) =>
    canPerformAction(action, { id: user?.id, roles }, workOrder),
  );
  const showAssignPicker = canPickAssignee({ id: user?.id, roles }, workOrder);
  const parts = workOrder.parts;
  const timelineEntries = TIMELINE_FIELDS.filter(
    (field) => workOrder[field.key],
  );
  const savedBlockReason =
    workOrder.status === 'BLOCKED' ? workOrder.blockReason?.trim() : null;

  const partColumns: TableColumn<WorkOrderPart>[] = [
    {
      key: 'sparePartId',
      header: 'Part',
      render: (row) => <SparePartNameCell sparePartId={row.sparePartId} />,
    },
    { key: 'quantityUsed', header: 'Quantity', align: 'right' },
    {
      key: 'unitCostAtCompletion',
      header: 'Unit cost',
      align: 'right',
      render: (row) => row.unitCostAtCompletion.toFixed(2),
    },
  ];

  return (
    <div className="flex flex-col gap-8">
      <Button variant="ghost" onClick={() => navigate('/work-orders')}>
        ← Work orders
      </Button>

      {showCreatedBanner && (
        <p
          role="status"
          className="font-display text-body font-normal text-text-mist"
        >
          Work order created.
        </p>
      )}

      <Surface tone="kelp" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-2">
            <span className="font-display text-caption font-normal uppercase text-text-silver">
              {reference}
            </span>
            <h1 className="font-display text-subheading font-medium text-text-platinum">
              {assetQuery.data?.tag ?? '—'}
            </h1>
            <p className="font-display text-meta font-normal text-text-silver">
              {toTitleCase(workOrder.priority)} priority
            </p>
            <p className="font-display text-meta font-normal text-text-silver">
              Assignee:{' '}
              <span className="text-text-platinum">
                {workOrder.assignedToUserId ? (
                  <AssigneeName userId={workOrder.assignedToUserId} />
                ) : (
                  'Unassigned'
                )}
              </span>
            </p>
            <p className="font-display text-body font-normal text-text-silver">
              {workOrder.description}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <StatusTag status={workOrder.status} />
            {workOrder.source === 'AUTO' && (
              <StatusTag status="AUTO" showDot={false} />
            )}
          </div>
        </div>

        {(actions.length > 0 || showAssignPicker) && (
          <div className="flex flex-wrap items-center gap-3">
            {actions.map((action) => (
              <Button
                key={action}
                variant={
                  action === 'cancel' || action === 'block'
                    ? 'ghost'
                    : 'primary'
                }
                loading={mutationForAction[action].isPending}
                onClick={() => mutationForAction[action].run()}
              >
                {actionLabel[action]}
              </Button>
            ))}
            {showAssignPicker && (
              <Button variant="ghost" onClick={() => setAssigning(true)}>
                {workOrder.assignedToUserId ? 'Reassign' : 'Assign to user'}
              </Button>
            )}
          </div>
        )}

        {actionError && (
          <p role="alert" className="font-ui text-ui text-accent-lavender">
            {actionError}
          </p>
        )}
      </Surface>

      {savedBlockReason && (
        <Panel padding="dense" className="flex flex-col gap-1">
          <span className="font-display text-caption font-normal uppercase text-text-silver">
            Blocked reason
          </span>
          <p className="font-ui text-ui font-normal text-text-ash whitespace-pre-wrap break-words">
            {savedBlockReason}
          </p>
        </Panel>
      )}

      {workOrder.aiNote && (
        <Panel padding="dense" className="flex flex-col gap-1">
          <span className="font-display text-caption font-normal uppercase text-text-silver">
            Diagnostic note
          </span>
          <p className="font-ui text-ui font-normal text-text-ash">
            {workOrder.aiNote}
          </p>
        </Panel>
      )}

      {parts.length > 0 && (
        <div className="flex flex-col gap-3">
          <Eyebrow tone="silver" size="label">
            Parts used
          </Eyebrow>
          <Table
            columns={partColumns}
            rows={parts}
            rowKey={(row) => row.sparePartId}
          />
          {workOrder.totalCost !== null && (
            <p className="font-display text-body font-normal text-text-silver">
              Total cost: {workOrder.totalCost.toFixed(2)}
            </p>
          )}
        </div>
      )}

      <div className="flex flex-col gap-3">
        <Eyebrow tone="silver" size="label">
          Timeline
        </Eyebrow>
        <Surface tone="kelp" className="flex flex-col gap-2">
          {timelineEntries.map((field) => (
            <div key={field.key} className="flex items-center justify-between">
              <span className="font-display text-body font-normal text-text-silver">
                {field.label}
              </span>
              <span className="font-display text-body font-normal text-text-platinum">
                {formatDateTime(workOrder[field.key] as string)}
              </span>
            </div>
          ))}
        </Surface>
      </div>

      <AssignWorkOrderDialog
        open={assigning}
        workOrderId={workOrder.id}
        currentAssigneeId={workOrder.assignedToUserId}
        onClose={() => setAssigning(false)}
        onAssigned={() => {
          setActionError(null);
          invalidateAfterTransition();
        }}
        onConflict={() => {
          void queryClient.invalidateQueries({
            queryKey: ['work-orders', 'detail', id],
          });
        }}
      />

      <CompleteWorkOrderDialog
        open={completing}
        workOrderId={workOrder.id}
        onClose={() => setCompleting(false)}
        onCompleted={() => {
          setActionError(null);
          invalidateAfterTransition();
        }}
        onConflict={() => {
          void queryClient.invalidateQueries({
            queryKey: ['work-orders', 'detail', id],
          });
        }}
      />

      <Dialog
        open={confirmingCancel}
        title="Cancel work order?"
        onClose={() => setConfirmingCancel(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmingCancel(false)}>
              Keep work order
            </Button>
            <Button
              loading={cancelMutation.isPending}
              onClick={() => cancelMutation.mutate()}
            >
              Cancel work order
            </Button>
          </>
        }
      >
        <p className="font-display text-body font-normal text-text-silver">
          This cancels {reference} for {assetQuery.data?.tag ?? 'this asset'}.
          This cannot be undone.
        </p>
      </Dialog>

      <Dialog
        open={confirmingBlock}
        title="Block work order?"
        onClose={closeBlockDialog}
      >
        <form
          onSubmit={handleBlockSubmit}
          noValidate
          className="flex flex-col gap-5"
        >
          <Field label="Reason" error={blockReasonError ?? undefined}>
            <textarea
              ref={blockReasonRef}
              rows={3}
              placeholder="Waiting on replacement bearing from supplier"
              value={blockReason}
              onChange={(event) => setBlockReason(event.target.value)}
            />
          </Field>

          <div className="flex items-center justify-end gap-3">
            <Button type="button" variant="ghost" onClick={closeBlockDialog}>
              Keep working
            </Button>
            <Button type="submit" loading={blockMutation.isPending}>
              Block work order
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
