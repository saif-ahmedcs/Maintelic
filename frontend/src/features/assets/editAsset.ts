import { z } from 'zod';
import {
  assetCriticalitySchema,
  type Asset,
  type UpdateAssetInput,
} from './api';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
  );
}

export const editAssetFormSchema = z.object({
  tag: z
    .string()
    .trim()
    .min(1, 'Tag is required')
    .max(255, 'Tag must be 255 characters or fewer'),
  assetTypeId: z.string().min(1, 'Asset type is required'),
  locationId: z.string().min(1, 'Location is required'),
  manufacturer: z
    .string()
    .trim()
    .max(255, 'Manufacturer must be 255 characters or fewer'),
  model: z.string().trim().max(255, 'Model must be 255 characters or fewer'),
  criticality: assetCriticalitySchema,
  installedAt: z
    .string()
    .refine(
      (value) => value === '' || isCalendarDate(value),
      'Enter a valid date',
    ),
});

export type EditAssetFormValues = z.infer<typeof editAssetFormSchema>;
export type EditAssetFieldErrors = Partial<
  Record<keyof EditAssetFormValues, string>
>;

export const INSTALLED_AT_CLEAR_ERROR =
  'The installed date can be changed but not removed once it is set.';

export function installedDateValue(installedAt: string | null): string {
  if (!installedAt) return '';
  const parsed = new Date(installedAt);
  return Number.isNaN(parsed.getTime())
    ? ''
    : parsed.toISOString().slice(0, 10);
}

const installedDateFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

export function formatInstalledDate(installedAt: string): string {
  const parsed = new Date(installedAt);
  return Number.isNaN(parsed.getTime())
    ? '—'
    : installedDateFormatter.format(parsed);
}

export function valuesFromAsset(asset: Asset): EditAssetFormValues {
  return {
    tag: asset.tag,
    assetTypeId: asset.assetTypeId,
    locationId: asset.locationId,
    manufacturer: asset.manufacturer ?? '',
    model: asset.model ?? '',
    criticality: asset.criticality,
    installedAt: installedDateValue(asset.installedAt),
  };
}

export type EditAssetValidation =
  | { ok: true; data: EditAssetFormValues }
  | { ok: false; errors: EditAssetFieldErrors };

export function validateEditAssetForm(
  values: EditAssetFormValues,
  asset: Asset,
): EditAssetValidation {
  const errors: EditAssetFieldErrors = {};

  const result = editAssetFormSchema.safeParse(values);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const key = issue.path[0] as keyof EditAssetFormValues | undefined;
      if (key && !errors[key]) errors[key] = issue.message;
    }
  }

  if (!errors.installedAt && asset.installedAt && values.installedAt === '') {
    errors.installedAt = INSTALLED_AT_CLEAR_ERROR;
  }

  if (!result.success || Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, data: result.data };
}

export function buildUpdateAssetInput(
  data: EditAssetFormValues,
  asset: Asset,
): UpdateAssetInput {
  const input: UpdateAssetInput = {};

  if (data.tag !== asset.tag) input.tag = data.tag;
  if (data.assetTypeId !== asset.assetTypeId) {
    input.assetTypeId = data.assetTypeId;
  }
  if (data.locationId !== asset.locationId) {
    input.locationId = data.locationId;
  }
  if (data.criticality !== asset.criticality) {
    input.criticality = data.criticality;
  }
  if (data.manufacturer !== (asset.manufacturer ?? '')) {
    input.manufacturer = data.manufacturer === '' ? null : data.manufacturer;
  }
  if (data.model !== (asset.model ?? '')) {
    input.model = data.model === '' ? null : data.model;
  }
  if (
    data.installedAt !== '' &&
    data.installedAt !== installedDateValue(asset.installedAt)
  ) {
    input.installedAt = data.installedAt;
  }

  return input;
}
