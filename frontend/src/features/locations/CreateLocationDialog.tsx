import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { Select, type SelectOption } from '../../design/Select';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import type { Plant } from '../plants/api';
import { createLocation, type Location } from './api';
import { parentOptionsFor } from './locationTree';

export interface CreateLocationDialogProps {
  open: boolean;
  onClose: () => void;
  plants: Plant[];
  locations: Location[];
  defaultPlantId?: string;
}

const createLocationFormSchema = z.object({
  plantId: z.string().min(1, 'Plant is required'),
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(255, 'Name must be 255 characters or fewer'),
  parentLocationId: z.string(),
});

type CreateLocationFormValues = z.infer<typeof createLocationFormSchema>;
type FieldErrors = Partial<Record<keyof CreateLocationFormValues, string>>;

const EMPTY_VALUES: CreateLocationFormValues = {
  plantId: '',
  name: '',
  parentLocationId: '',
};

const NO_PARENT_OPTION: SelectOption = {
  value: '',
  label: 'No parent (top level)',
};

export function CreateLocationDialog({
  open,
  onClose,
  plants,
  locations,
  defaultPlantId,
}: CreateLocationDialogProps) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<CreateLocationFormValues>(EMPTY_VALUES);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const knownPlantIds = useMemo(
    () => new Set(plants.map((plant) => plant.id)),
    [plants],
  );
  const initialPlantId =
    defaultPlantId && knownPlantIds.has(defaultPlantId) ? defaultPlantId : '';
  const plantId = values.plantId || initialPlantId;

  const plantOptions: SelectOption[] = useMemo(
    () => plants.map((plant) => ({ value: plant.id, label: plant.name })),
    [plants],
  );

  const parentOptions: SelectOption[] = useMemo(
    () =>
      plantId
        ? [NO_PARENT_OPTION, ...parentOptionsFor(locations, plantId)]
        : [NO_PARENT_OPTION],
    [locations, plantId],
  );

  const mutation = useMutation({
    mutationFn: createLocation,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['locations'] });
      handleClose();
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        if (error.status === 404) {
          void queryClient.invalidateQueries({ queryKey: ['locations'] });
          void queryClient.invalidateQueries({ queryKey: ['plants'] });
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
    setValues(EMPTY_VALUES);
    setFieldErrors({});
    setFormError(null);
    mutation.reset();
    onClose();
  }

  function handlePlantChange(nextPlantId: string) {
    setValues((prev) => ({
      ...prev,
      plantId: nextPlantId,
      parentLocationId: '',
    }));
    setFieldErrors((prev) => ({
      ...prev,
      plantId: undefined,
      parentLocationId: undefined,
    }));
  }

  function setField<K extends 'name' | 'parentLocationId'>(
    key: K,
    value: CreateLocationFormValues[K],
  ) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const result = createLocationFormSchema.safeParse({ ...values, plantId });
    if (!result.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof CreateLocationFormValues | undefined;
        if (key && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setFormError(null);
      if (nextErrors.name && !nextErrors.plantId) nameRef.current?.focus();
      return;
    }

    setFieldErrors({});
    setFormError(null);

    const data = result.data;
    mutation.mutate({
      plantId: data.plantId,
      name: data.name,
      parentLocationId: data.parentLocationId || undefined,
    });
  }

  return (
    <Dialog open={open} title="Add location" onClose={handleClose}>
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        <div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto pr-1">
          <Field
            label="Plant"
            error={fieldErrors.plantId}
            hint="Fixed once the location is created"
          >
            <Select
              options={plantOptions}
              value={plantId}
              onChange={handlePlantChange}
              placeholder="Select a plant"
            />
          </Field>

          <Field label="Name" error={fieldErrors.name}>
            <input
              ref={nameRef}
              type="text"
              placeholder="Main Hall"
              value={values.name}
              onChange={(event) => setField('name', event.target.value)}
            />
          </Field>

          <Field
            label="Parent location"
            error={fieldErrors.parentLocationId}
            hint={
              plantId
                ? 'Optional. Nest this inside another area of the same plant'
                : 'Select a plant first'
            }
          >
            <Select
              options={parentOptions}
              value={values.parentLocationId}
              onChange={(value) => setField('parentLocationId', value)}
              searchable
              disabled={!plantId}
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
            Add location
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
