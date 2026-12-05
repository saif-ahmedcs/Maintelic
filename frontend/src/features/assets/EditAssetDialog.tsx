import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../design/Button';
import { Dialog } from '../../design/Dialog';
import { Field } from '../../design/Field';
import { Select, type SelectOption } from '../../design/Select';
import { StatusTag } from '../../design/StatusTag';
import { ApiError, NetworkError, toUserMessage } from '../../lib/api/errors';
import { updateAsset, type Asset, type UpdateAssetInput } from './api';
import {
  INSTALLED_AT_CLEAR_ERROR,
  buildUpdateAssetInput,
  validateEditAssetForm,
  valuesFromAsset,
  type EditAssetFieldErrors,
  type EditAssetFormValues,
} from './editAsset';
import type { ReferenceDataStatus } from './useAssetFormOptions';

export interface EditAssetDialogProps {
  open: boolean;
  onClose: () => void;
  asset: Asset | null;
  assetTypeOptions: SelectOption[];
  locationOptions: SelectOption[];
  /** locationId -> plant name; shown under Location so a move across plants is visible. */
  plantNameByLocationId?: ReadonlyMap<string, string>;
  /** State of the type/location lists; the dialog stays usable if they fail. */
  referenceData?: ReferenceDataStatus;
  /** Called with the saved asset after a successful update. */
  onSaved?: (asset: Asset) => void;
}

const CRITICALITY_OPTIONS: SelectOption[] = [
  { value: 'LOW', label: 'Low' },
  { value: 'MEDIUM', label: 'Medium' },
  { value: 'HIGH', label: 'High' },
  { value: 'CRITICAL', label: 'Critical' },
];

// The backend maps a Postgres unique violation to this exact message.
const DUPLICATE_RECORD_MESSAGE = 'A record with these details already exists';
// AssetsService.update() throws these when a referenced row is gone.
const ASSET_TYPE_NOT_FOUND = /^Asset type .+ not found$/;
const LOCATION_NOT_FOUND = /^Location .+ not found$/;

/**
 * Keeps the asset's current type/location selectable while the option lists
 * are loading, if they failed to load, or if they do not contain it. Without
 * this the select would render empty and the relationship would look unset.
 */
function withCurrentOption(
  options: SelectOption[],
  value: string,
  label: string,
): SelectOption[] {
  if (!value || options.some((option) => option.value === value)) {
    return options;
  }
  return [{ value, label }, ...options];
}

interface EditAssetFormProps extends Omit<
  EditAssetDialogProps,
  'open' | 'asset'
> {
  asset: Asset;
  onPendingChange: (pending: boolean) => void;
}

function EditAssetForm({
  asset,
  assetTypeOptions,
  locationOptions,
  plantNameByLocationId,
  referenceData = 'ready',
  onClose,
  onSaved,
  onPendingChange,
}: EditAssetFormProps) {
  const queryClient = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState<EditAssetFormValues>(() =>
    valuesFromAsset(asset),
  );
  const [fieldErrors, setFieldErrors] = useState<EditAssetFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);

  // Focus the first invalid control once its aria-invalid has rendered. Field
  // sets aria-invalid on the control, and DOM order is field order.
  useEffect(() => {
    if (focusRequest === 0) return;
    formRef.current
      ?.querySelector<HTMLElement>('[aria-invalid="true"]')
      ?.focus();
  }, [focusRequest]);

  const mutation = useMutation({
    mutationFn: (input: UpdateAssetInput) => updateAsset(asset.id, input),
    onSuccess: (saved) => {
      // Show the saved asset immediately, then refetch everything that
      // renders asset data: the detail page, every asset list, the dashboard,
      // the plan / work order / telemetry pickers and the per-row tag lookups
      // all live under ['assets', ...]. An update is also an audit entry.
      queryClient.setQueryData(['assets', 'detail', saved.id], saved);
      void queryClient.invalidateQueries({ queryKey: ['assets'] });
      void queryClient.invalidateQueries({ queryKey: ['audit'] });
      onSaved?.(saved);
      onClose();
    },
    onError: (error) => {
      let nextFieldErrors: EditAssetFieldErrors = {};
      let nextFormError: string | null = null;

      if (error instanceof ApiError) {
        const { field, message } = toUserMessage(error);

        if (error.status === 404 && ASSET_TYPE_NOT_FOUND.test(error.message)) {
          // The chosen type was deleted after the lists were loaded.
          void queryClient.invalidateQueries({ queryKey: ['asset-types'] });
          nextFieldErrors = {
            assetTypeId: 'This asset type no longer exists. Choose another.',
          };
        } else if (
          error.status === 404 &&
          LOCATION_NOT_FOUND.test(error.message)
        ) {
          void queryClient.invalidateQueries({ queryKey: ['locations'] });
          nextFieldErrors = {
            locationId: 'This location no longer exists. Choose another.',
          };
        } else if (error.status === 404) {
          void queryClient.invalidateQueries({ queryKey: ['assets'] });
          nextFormError =
            'This asset no longer exists. Close this dialog to refresh.';
        } else if (
          error.status === 409 &&
          error.message === DUPLICATE_RECORD_MESSAGE
        ) {
          // The asset tag is the only unique column PATCH /assets/:id writes.
          nextFieldErrors = { tag: 'An asset with this tag already exists.' };
        } else if (field && field in values) {
          nextFieldErrors = { [field]: message } as EditAssetFieldErrors;
        } else {
          nextFormError = message;
        }
      } else if (error instanceof NetworkError) {
        nextFormError = error.message;
      } else {
        nextFormError = 'Something went wrong. Try again.';
      }

      setFieldErrors(nextFieldErrors);
      setFormError(nextFormError);
      if (Object.keys(nextFieldErrors).length > 0) {
        setFocusRequest((count) => count + 1);
      }
    },
  });

  const { isPending } = mutation;
  useEffect(() => {
    onPendingChange(isPending);
    return () => onPendingChange(false);
  }, [isPending, onPendingChange]);

  function setField<K extends keyof EditAssetFormValues>(
    key: K,
    value: EditAssetFormValues[K],
  ) {
    setValues((prev) => ({ ...prev, [key]: value }));
    // Editing a field answers the error shown against it.
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending) return;

    const result = validateEditAssetForm(values, asset);
    if (!result.ok) {
      setFieldErrors(result.errors);
      setFormError(null);
      setFocusRequest((count) => count + 1);
      return;
    }

    setFieldErrors({});
    setFormError(null);

    const input = buildUpdateAssetInput(result.data, asset);
    if (Object.keys(input).length === 0) {
      // Nothing changed: no request and no audit entry.
      onClose();
      return;
    }

    mutation.mutate(input);
  }

  const referenceLoading = referenceData === 'loading';
  const typeOptions = withCurrentOption(
    assetTypeOptions,
    asset.assetTypeId,
    'Current asset type',
  );
  const locOptions = withCurrentOption(
    locationOptions,
    asset.locationId,
    'Current location',
  );
  const plantName = plantNameByLocationId?.get(values.locationId);

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      noValidate
      className="flex flex-col gap-5"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <span className="font-display text-label font-normal uppercase text-text-silver">
            Status
          </span>
          <StatusTag status={asset.status} />
        </div>
        <p className="font-display text-body font-normal text-text-silver">
          {asset.status === 'DECOMMISSIONED'
            ? 'Decommissioned is permanent, so the status can’t be changed.'
            : 'Status can’t be changed here. Use Change status on the asset page.'}
        </p>
      </div>

      <div className="flex max-h-[60vh] flex-col gap-5 overflow-y-auto pr-1">
        <Field label="Tag" error={fieldErrors.tag}>
          <input
            type="text"
            placeholder="PUMP-01"
            autoComplete="off"
            value={values.tag}
            onChange={(event) => setField('tag', event.target.value)}
          />
        </Field>

        <Field label="Asset type" error={fieldErrors.assetTypeId}>
          <Select
            options={typeOptions}
            value={values.assetTypeId}
            onChange={(value) => setField('assetTypeId', value)}
            disabled={referenceLoading}
            searchable
            placeholder={
              referenceLoading ? 'Loading asset types…' : 'Select an asset type'
            }
          />
        </Field>

        <Field
          label="Location"
          error={fieldErrors.locationId}
          hint={plantName ? `Plant: ${plantName}` : undefined}
        >
          <Select
            options={locOptions}
            value={values.locationId}
            onChange={(value) => setField('locationId', value)}
            disabled={referenceLoading}
            searchable
            placeholder={
              referenceLoading ? 'Loading locations…' : 'Select a location'
            }
          />
        </Field>

        {referenceData === 'error' && (
          <p role="status" className="font-ui text-ui text-text-silver">
            Asset types and locations couldn’t be loaded, so only the current
            ones are available. You can still edit the other fields.
          </p>
        )}

        <Field label="Criticality" error={fieldErrors.criticality}>
          <Select
            options={CRITICALITY_OPTIONS}
            value={values.criticality}
            onChange={(value) =>
              setField(
                'criticality',
                value as EditAssetFormValues['criticality'],
              )
            }
          />
        </Field>

        <Field label="Manufacturer" error={fieldErrors.manufacturer}>
          <input
            type="text"
            autoComplete="off"
            value={values.manufacturer}
            onChange={(event) => setField('manufacturer', event.target.value)}
          />
        </Field>

        <Field label="Model" error={fieldErrors.model}>
          <input
            type="text"
            autoComplete="off"
            value={values.model}
            onChange={(event) => setField('model', event.target.value)}
          />
        </Field>

        <Field
          label="Installed on"
          error={fieldErrors.installedAt}
          hint={asset.installedAt ? INSTALLED_AT_CLEAR_ERROR : undefined}
        >
          <input
            type="date"
            value={values.installedAt}
            onChange={(event) => setField('installedAt', event.target.value)}
          />
        </Field>
      </div>

      {formError && (
        <p role="alert" className="font-ui text-ui text-accent-lavender">
          {formError}
        </p>
      )}

      <div className="flex items-center justify-end gap-3">
        <Button
          type="button"
          variant="ghost"
          onClick={onClose}
          disabled={isPending}
        >
          Cancel
        </Button>
        <Button type="submit" loading={isPending}>
          Save changes
        </Button>
      </div>
    </form>
  );
}

export function EditAssetDialog({
  open,
  onClose,
  asset,
  ...formProps
}: EditAssetDialogProps) {
  // While a save is in flight the dialog cannot be dismissed (X, Escape or
  // backdrop), so a failure is always seen where it can be fixed.
  const pendingRef = useRef(false);
  const handlePendingChange = useCallback((pending: boolean) => {
    pendingRef.current = pending;
  }, []);

  if (!asset) return null;

  return (
    <Dialog
      open={open}
      title={`Edit ${asset.tag}`}
      onClose={() => {
        if (!pendingRef.current) onClose();
      }}
    >
      <EditAssetForm
        key={asset.id}
        asset={asset}
        onClose={onClose}
        onPendingChange={handlePendingChange}
        {...formProps}
      />
    </Dialog>
  );
}
