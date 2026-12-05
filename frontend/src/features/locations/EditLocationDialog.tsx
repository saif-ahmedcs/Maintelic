import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { Select, type SelectOption } from '../../design/Select';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import type { Plant } from '../plants/api';
import { updateLocation, type Location, type UpdateLocationInput } from './api';
import { parentOptionsFor } from './locationTree';

export interface EditLocationDialogProps {
  open: boolean;
  onClose: () => void;
  location: Location | null;
  plants: Plant[];
  locations: Location[];
}

const editLocationFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(255, 'Name must be 255 characters or fewer'),
  parentLocationId: z.string(),
});

type EditLocationFormValues = z.infer<typeof editLocationFormSchema>;
type FieldErrors = Partial<Record<keyof EditLocationFormValues, string>>;

const EMPTY_VALUES: EditLocationFormValues = {
  name: '',
  parentLocationId: '',
};

const NO_PARENT_OPTION: SelectOption = {
  value: '',
  label: 'No parent (top level)',
};

function valuesFromLocation(location: Location | null): EditLocationFormValues {
  if (!location) return EMPTY_VALUES;
  return {
    name: location.name,
    parentLocationId: location.parentLocationId ?? '',
  };
}

export function EditLocationDialog({
  open,
  onClose,
  location,
  plants,
  locations,
}: EditLocationDialogProps) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<EditLocationFormValues>(
    valuesFromLocation(location),
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // Reset the form whenever a different location is opened for editing.
  useEffect(() => {
    setValues(valuesFromLocation(location));
    setFieldErrors({});
    setFormError(null);
  }, [location]);

  const plantName =
    plants.find((plant) => plant.id === location?.plantId)?.name ?? '';

  // Same plant only, and never the location itself or anything beneath it
  // (the backend accepts such a parent, which would create a cycle).
  const parentOptions: SelectOption[] = useMemo(
    () =>
      location
        ? [
            NO_PARENT_OPTION,
            ...parentOptionsFor(locations, location.plantId, location.id),
          ]
        : [NO_PARENT_OPTION],
    [locations, location],
  );

  const mutation = useMutation({
    mutationFn: (input: UpdateLocationInput) => {
      if (!location) throw new Error('No location selected');
      return updateLocation(location.id, input);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['locations'] });
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        // Edited location or chosen parent deleted elsewhere.
        if (error.status === 404) {
          void queryClient.invalidateQueries({ queryKey: ['locations'] });
        }
        const { field, message } = toUserMessage(error);
        if (field && field in EMPTY_VALUES) {
          setFieldErrors({ [field]: message } as FieldErrors);
          setFormError(null);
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

  function setField<K extends keyof EditLocationFormValues>(
    key: K,
    value: EditLocationFormValues[K],
  ) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!location) return;

    const result = editLocationFormSchema.safeParse(values);
    if (!result.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof EditLocationFormValues | undefined;
        if (key && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setFormError(null);
      if (nextErrors.name) nameRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setFormError(null);

    // Send only what changed so the audit trail records real edits.
    const data = result.data;
    const changes: UpdateLocationInput = {};
    if (data.name !== location.name) changes.name = data.name;
    if (data.parentLocationId !== (location.parentLocationId ?? '')) {
      changes.parentLocationId = data.parentLocationId || null;
    }
    if (Object.keys(changes).length === 0) {
      handleClose();
      return;
    }
    mutation.mutate(changes);
  }

  return (
    <Dialog
      open={open}
      title={`Edit ${location?.name ?? 'location'}`}
      onClose={handleClose}
    >
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        <div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto pr-1">
          <Field
            label="Plant"
            hint="A location cannot be moved to another plant"
          >
            <input type="text" value={plantName} disabled readOnly />
          </Field>

          <Field label="Name" error={fieldErrors.name}>
            <input
              ref={nameRef}
              type="text"
              value={values.name}
              onChange={(event) => setField('name', event.target.value)}
            />
          </Field>

          <Field
            label="Parent location"
            error={fieldErrors.parentLocationId}
            hint="Optional. Choose another area of the same plant"
          >
            <Select
              options={parentOptions}
              value={values.parentLocationId}
              onChange={(value) => setField('parentLocationId', value)}
              searchable
            />
          </Field>
        </div>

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
            Save changes
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
