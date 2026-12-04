import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { ApiError, NetworkError, toUserMessage } from '../../lib/api/errors';
import {
  createPlant,
  updatePlant,
  type Plant,
  type UpdatePlantInput,
} from './api';

export type PlantSavedMode = 'created' | 'updated';

export interface PlantFormDialogProps {
  open: boolean;
  onClose: () => void;
  plant: Plant | null;
  onSaved?: (plant: Plant, mode: PlantSavedMode) => void;
}

const plantFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(255, 'Name must be 255 characters or fewer'),
  address: z
    .string()
    .trim()
    .max(255, 'Address must be 255 characters or fewer'),
});

type PlantFormValues = z.infer<typeof plantFormSchema>;
type FieldErrors = Partial<Record<keyof PlantFormValues, string>>;

const EMPTY_VALUES: PlantFormValues = { name: '', address: '' };

function valuesFromPlant(plant: Plant | null): PlantFormValues {
  if (!plant) return EMPTY_VALUES;
  return { name: plant.name, address: plant.address ?? '' };
}

export function PlantFormDialog({
  open,
  onClose,
  plant,
  onSaved,
}: PlantFormDialogProps) {
  const queryClient = useQueryClient();
  const isEdit = plant !== null;
  const [values, setValues] = useState<PlantFormValues>(valuesFromPlant(plant));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValues(valuesFromPlant(plant));
    setFieldErrors({});
    setFormError(null);
  }, [open, plant]);

  const mutation = useMutation({
    mutationFn: async (data: PlantFormValues): Promise<Plant | null> => {
      if (!plant) {
        return createPlant({
          name: data.name,
          ...(data.address ? { address: data.address } : {}),
        });
      }

      const patch: UpdatePlantInput = {};
      if (data.name !== plant.name) patch.name = data.name;
      if (data.address !== (plant.address ?? '')) {
        patch.address = data.address === '' ? null : data.address;
      }
      if (Object.keys(patch).length === 0) return null;
      return updatePlant(plant.id, patch);
    },
    onSuccess: (saved) => {
      if (saved) {
        void queryClient.invalidateQueries({ queryKey: ['plants'] });
        onSaved?.(saved, isEdit ? 'updated' : 'created');
      }
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        if (error.status === 404) {
          void queryClient.invalidateQueries({ queryKey: ['plants'] });
          setFormError(
            'This plant no longer exists. Close this dialog to refresh the list.',
          );
          return;
        }
        const { field, message } = toUserMessage(error);
        if (field && field in EMPTY_VALUES) {
          setFieldErrors({ [field]: message } as FieldErrors);
          setFormError(null);
        } else {
          setFormError(message);
        }
      } else if (error instanceof NetworkError) {
        setFormError(error.message);
      } else {
        setFormError('Something went wrong. Try again.');
      }
    },
  });

  function handleClose() {
    if (mutation.isPending) return;
    setFieldErrors({});
    setFormError(null);
    onClose();
  }

  function setField<K extends keyof PlantFormValues>(
    key: K,
    value: PlantFormValues[K],
  ) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const result = plantFormSchema.safeParse(values);
    if (!result.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof PlantFormValues | undefined;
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
    mutation.mutate(result.data);
  }

  return (
    <Dialog
      open={open}
      title={isEdit ? `Edit ${plant.name}` : 'Add plant'}
      onClose={handleClose}
    >
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        <div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto pr-1">
          <Field label="Name" error={fieldErrors.name}>
            <input
              ref={nameRef}
              type="text"
              placeholder="Alexandria Plant"
              autoComplete="off"
              value={values.name}
              onChange={(event) => setField('name', event.target.value)}
            />
          </Field>

          <Field label="Address" error={fieldErrors.address} hint="Optional">
            <input
              type="text"
              placeholder="123 Industrial Rd"
              autoComplete="off"
              value={values.address}
              onChange={(event) => setField('address', event.target.value)}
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
            {isEdit ? 'Save changes' : 'Add plant'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
