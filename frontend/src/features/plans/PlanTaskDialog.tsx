import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import {
  createMaintenanceTask,
  updateMaintenanceTask,
  type MaintenanceTask,
} from './api';

export interface PlanTaskDialogProps {
  open: boolean;
  onClose: () => void;
  planId: string;
  task: MaintenanceTask | null;
  onSaved?: (mode: 'created' | 'updated') => void;
}

const taskFormSchema = z.object({
  description: z
    .string()
    .trim()
    .min(1, 'Description is required')
    .max(255, 'Description must be 255 characters or fewer'),
});

type TaskFormValues = z.infer<typeof taskFormSchema>;
type FieldErrors = Partial<Record<keyof TaskFormValues, string>>;

const EMPTY_VALUES: TaskFormValues = { description: '' };

export function PlanTaskDialog({
  open,
  onClose,
  planId,
  task,
  onSaved,
}: PlanTaskDialogProps) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<TaskFormValues>(
    task ? { description: task.description } : EMPTY_VALUES,
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  const editing = task !== null;

  useEffect(() => {
    if (!open) return;
    setValues(task ? { description: task.description } : EMPTY_VALUES);
    setFieldErrors({});
    setFormError(null);
  }, [open, task]);

  const mutation = useMutation({
    mutationFn: (input: TaskFormValues) =>
      task
        ? updateMaintenanceTask(planId, task.id, input)
        : createMaintenanceTask(planId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['maintenance-plans'] });
      onSaved?.(editing ? 'updated' : 'created');
      handleClose();
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        const { field, message } = toUserMessage(error);
        if (field && field in EMPTY_VALUES) {
          setFieldErrors({ [field]: message } as FieldErrors);
          setFormError(null);
        } else if (error.status === 404) {
          setFormError(
            'This task or plan no longer exists. Close this dialog and refresh the page.',
          );
        } else {
          setFormError(message);
        }
      } else {
        setFormError('Something went wrong. Try again.');
      }
    },
  });

  function handleClose() {
    setFieldErrors({});
    setFormError(null);
    mutation.reset();
    onClose();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const result = taskFormSchema.safeParse(values);
    if (!result.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof TaskFormValues | undefined;
        if (key && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setFormError(null);
      if (nextErrors.description) descriptionRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setFormError(null);
    mutation.mutate(result.data);
  }

  return (
    <Dialog
      open={open}
      title={editing ? 'Edit task' : 'Add task'}
      onClose={handleClose}
    >
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        <Field
          label="Description"
          error={fieldErrors.description}
          hint={
            editing
              ? undefined
              : 'New tasks are added to the end of the task list'
          }
        >
          <input
            ref={descriptionRef}
            type="text"
            placeholder="Check lubrication"
            value={values.description}
            onChange={(event) => setValues({ description: event.target.value })}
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
            {editing ? 'Save changes' : 'Add task'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
