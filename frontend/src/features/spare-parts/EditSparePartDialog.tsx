import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { ApiError, toUserMessage } from '../../lib/api/errors';
import { formatNumber } from '../../lib/format';
import {
  updateSparePart,
  type SparePart,
  type UpdateSparePartInput,
} from './api';

export interface EditSparePartDialogProps {
  open: boolean;
  onClose: () => void;
  part: SparePart | null;
}

const editSparePartFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(255, 'Name must be 255 characters or fewer'),
  reorderThreshold: z
    .string()
    .trim()
    .min(1, 'Reorder threshold is required')
    .refine(
      (value) => /^\d+$/.test(value),
      'Reorder threshold must be a whole number',
    )
    .refine(
      (value) => Number(value) <= 1_000_000,
      'Reorder threshold must be 1,000,000 or fewer',
    ),
  unitCost: z
    .string()
    .trim()
    .min(1, 'Unit cost is required')
    .refine(
      (value) => /^\d+(\.\d{1,2})?$/.test(value),
      'Unit cost must be a number with up to 2 decimal places',
    )
    .refine(
      (value) => Number(value) <= 99_999_999.99,
      'Unit cost must be 99,999,999.99 or fewer',
    ),
});

type EditSparePartFormValues = z.infer<typeof editSparePartFormSchema>;
type FieldErrors = Partial<Record<keyof EditSparePartFormValues, string>>;

const FIELD_ORDER: (keyof EditSparePartFormValues)[] = [
  'name',
  'reorderThreshold',
  'unitCost',
];

function valuesFromPart(part: SparePart): EditSparePartFormValues {
  return {
    name: part.name,
    reorderThreshold: String(part.reorderThreshold),
    unitCost: String(part.unitCost),
  };
}

function EditSparePartForm({
  part,
  onClose,
}: {
  part: SparePart;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<EditSparePartFormValues>(() =>
    valuesFromPart(part),
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const inputRefs = useRef<
    Partial<Record<keyof EditSparePartFormValues, HTMLInputElement | null>>
  >({});

  const mutation = useMutation({
    mutationFn: (input: UpdateSparePartInput) =>
      updateSparePart(part.id, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['spare-parts'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        const { field, message } = toUserMessage(error);
        if (field && field in values) {
          setFieldErrors({ [field]: message } as FieldErrors);
          setFormError(null);
        } else {
          setFieldErrors({});
          setFormError(message);
        }
      } else {
        setFieldErrors({});
        setFormError('Something went wrong. Try again.');
      }
    },
  });

  function setField<K extends keyof EditSparePartFormValues>(
    key: K,
    value: EditSparePartFormValues[K],
  ) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const result = editSparePartFormSchema.safeParse(values);
    if (!result.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof EditSparePartFormValues | undefined;
        if (key && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      setFormError(null);
      const firstInvalid = FIELD_ORDER.find((key) => nextErrors[key]);
      if (firstInvalid) inputRefs.current[firstInvalid]?.focus();
      return;
    }

    setFieldErrors({});
    setFormError(null);

    const data = result.data;
    const input: UpdateSparePartInput = {};
    if (data.name !== part.name) input.name = data.name;
    if (Number(data.reorderThreshold) !== part.reorderThreshold) {
      input.reorderThreshold = Number(data.reorderThreshold);
    }
    if (Number(data.unitCost) !== part.unitCost) {
      input.unitCost = Number(data.unitCost);
    }

    if (Object.keys(input).length === 0) {
      onClose();
      return;
    }

    mutation.mutate(input);
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
      <p className="font-display text-body font-normal text-text-silver">
        {formatNumber(part.quantityOnHand)} on hand. Stock quantity can&rsquo;t
        be changed here — use Restock or Adjust.
      </p>

      <div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto pr-1">
        <Field label="Name" error={fieldErrors.name}>
          <input
            ref={(node) => {
              inputRefs.current.name = node;
            }}
            type="text"
            value={values.name}
            onChange={(event) => setField('name', event.target.value)}
          />
        </Field>

        <Field
          label="Reorder threshold"
          error={fieldErrors.reorderThreshold}
          hint="Whole number, 0 to 1,000,000. The part counts as low stock at or below this quantity."
        >
          <input
            ref={(node) => {
              inputRefs.current.reorderThreshold = node;
            }}
            type="number"
            min={0}
            max={1_000_000}
            step={1}
            value={values.reorderThreshold}
            onChange={(event) =>
              setField('reorderThreshold', event.target.value)
            }
          />
        </Field>

        <Field label="Unit cost" error={fieldErrors.unitCost}>
          <input
            ref={(node) => {
              inputRefs.current.unitCost = node;
            }}
            type="number"
            min={0}
            max={99_999_999.99}
            step={0.01}
            value={values.unitCost}
            onChange={(event) => setField('unitCost', event.target.value)}
          />
        </Field>
      </div>

      {formError && (
        <p role="alert" className="font-ui text-ui text-accent-lavender">
          {formError}
        </p>
      )}

      <div className="flex items-center justify-end gap-3">
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={mutation.isPending}>
          Save changes
        </Button>
      </div>
    </form>
  );
}

export function EditSparePartDialog({
  open,
  onClose,
  part,
}: EditSparePartDialogProps) {
  if (!part) return null;

  return (
    <Dialog open={open} title={`Edit ${part.sku}`} onClose={onClose}>
      <EditSparePartForm part={part} onClose={onClose} />
    </Dialog>
  );
}
