import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { ApiError, NetworkError, toUserMessage } from '../../lib/api/errors';
import { formatNumber } from '../../lib/format';
import {
  createAssetType,
  updateAssetType,
  type AssetType,
  type UpdateAssetTypeInput,
} from './api';
import { useAssetTypeUsage } from './useAssetTypeUsage';

export type AssetTypeSavedMode = 'created' | 'updated';

export interface AssetTypeFormDialogProps {
  open: boolean;
  onClose: () => void;
  assetType: AssetType | null;
  onSaved?: (assetType: AssetType, mode: AssetTypeSavedMode) => void;
}

const assetTypeFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name is required')
    .max(255, 'Name must be 255 characters or fewer'),
  category: z
    .string()
    .trim()
    .max(255, 'Category must be 255 characters or fewer'),
});

type AssetTypeFormValues = z.infer<typeof assetTypeFormSchema>;
type FieldErrors = Partial<Record<keyof AssetTypeFormValues, string>>;

const EMPTY_VALUES: AssetTypeFormValues = { name: '', category: '' };

function valuesFromAssetType(assetType: AssetType | null): AssetTypeFormValues {
  if (!assetType) return EMPTY_VALUES;
  return { name: assetType.name, category: assetType.category ?? '' };
}

export function AssetTypeFormDialog({
  open,
  onClose,
  assetType,
  onSaved,
}: AssetTypeFormDialogProps) {
  const queryClient = useQueryClient();
  const isEdit = assetType !== null;
  const [values, setValues] = useState<AssetTypeFormValues>(
    valuesFromAssetType(assetType),
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const usageQuery = useAssetTypeUsage(assetType?.id, open && isEdit);
  const usageCount = usageQuery.data;

  useEffect(() => {
    if (!open) return;
    setValues(valuesFromAssetType(assetType));
    setFieldErrors({});
    setFormError(null);
  }, [open, assetType]);

  const mutation = useMutation({
    mutationFn: async (
      data: AssetTypeFormValues,
    ): Promise<AssetType | null> => {
      if (!assetType) {
        return createAssetType({
          name: data.name,
          ...(data.category ? { category: data.category } : {}),
        });
      }

      const patch: UpdateAssetTypeInput = {};
      if (data.name !== assetType.name) patch.name = data.name;
      if (data.category !== (assetType.category ?? '')) {
        patch.category = data.category === '' ? null : data.category;
      }
      if (Object.keys(patch).length === 0) return null;
      return updateAssetType(assetType.id, patch);
    },
    onSuccess: (saved) => {
      if (saved) {
        void queryClient.invalidateQueries({ queryKey: ['asset-types'] });
        onSaved?.(saved, isEdit ? 'updated' : 'created');
      }
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        if (error.status === 404) {
          void queryClient.invalidateQueries({ queryKey: ['asset-types'] });
          setFormError(
            'This asset type no longer exists. Close this dialog to refresh the list.',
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
    mutation.reset();
    onClose();
  }

  function setField<K extends keyof AssetTypeFormValues>(
    key: K,
    value: AssetTypeFormValues[K],
  ) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const result = assetTypeFormSchema.safeParse(values);
    if (!result.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of result.error.issues) {
        const key = issue.path[0] as keyof AssetTypeFormValues | undefined;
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
      title={isEdit ? `Edit ${assetType.name}` : 'Add asset type'}
      onClose={handleClose}
    >
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
        <div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto pr-1">
          <Field label="Name" error={fieldErrors.name}>
            <input
              ref={nameRef}
              type="text"
              placeholder="Centrifugal pump"
              autoComplete="off"
              value={values.name}
              onChange={(event) => setField('name', event.target.value)}
            />
          </Field>

          <Field
            label="Category"
            error={fieldErrors.category}
            hint="Optional. Groups related types, e.g. Rotating equipment"
          >
            <input
              type="text"
              placeholder="Rotating equipment"
              autoComplete="off"
              value={values.category}
              onChange={(event) => setField('category', event.target.value)}
            />
          </Field>

          {isEdit && (
            <p
              role="status"
              className="font-ui text-ui text-text-silver"
              data-testid="asset-type-usage"
            >
              {usageQuery.isPending ? (
                'Checking which assets use this type…'
              ) : usageCount === undefined ? (
                'Could not check which assets use this type.'
              ) : usageCount === 0 ? (
                'No assets use this type yet.'
              ) : (
                <>
                  Used by {formatNumber(usageCount)}{' '}
                  {usageCount === 1 ? 'asset' : 'assets'}.{' '}
                  <Link
                    to={`/assets?assetTypeId=${encodeURIComponent(assetType.id)}`}
                    className="ui-link text-text-platinum"
                  >
                    View assets
                  </Link>
                </>
              )}
            </p>
          )}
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
            {isEdit ? 'Save changes' : 'Add asset type'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
