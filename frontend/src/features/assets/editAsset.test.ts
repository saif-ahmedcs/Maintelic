import { describe, expect, it } from 'vitest';
import type { Asset } from './api';
import {
  INSTALLED_AT_CLEAR_ERROR,
  buildUpdateAssetInput,
  formatInstalledDate,
  installedDateValue,
  validateEditAssetForm,
  valuesFromAsset,
  type EditAssetFormValues,
} from './editAsset';

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'asset-1',
    assetTypeId: 'type-1',
    locationId: 'location-1',
    tag: 'PUMP-01',
    manufacturer: 'Grundfos',
    model: 'CR 15',
    criticality: 'HIGH',
    status: 'OPERATIONAL',
    installedAt: '2024-01-15T00:00:00.000Z',
    ...overrides,
  };
}

function valid(
  asset: Asset,
  overrides: Partial<EditAssetFormValues> = {},
): EditAssetFormValues {
  const result = validateEditAssetForm(
    { ...valuesFromAsset(asset), ...overrides },
    asset,
  );
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.data;
}

describe('installedDateValue / formatInstalledDate', () => {
  it('uses the UTC calendar date so it round-trips with the backend', () => {
    expect(installedDateValue('2024-01-15T00:00:00.000Z')).toBe('2024-01-15');
    // 23:30 UTC is still the 15th, whatever the browser's time zone is.
    expect(installedDateValue('2024-01-15T23:30:00.000Z')).toBe('2024-01-15');
  });

  it('is empty for a missing or unparsable date', () => {
    expect(installedDateValue(null)).toBe('');
    expect(installedDateValue('not a date')).toBe('');
  });

  it('formats for display in the same UTC frame', () => {
    expect(formatInstalledDate('2024-01-15T00:00:00.000Z')).toBe('15 Jan 2024');
    expect(formatInstalledDate('2024-01-15T23:59:00.000Z')).toBe('15 Jan 2024');
    expect(formatInstalledDate('nope')).toBe('—');
  });
});

describe('valuesFromAsset', () => {
  it('maps every editable field and turns nulls into empty strings', () => {
    expect(
      valuesFromAsset(
        makeAsset({ manufacturer: null, model: null, installedAt: null }),
      ),
    ).toEqual({
      tag: 'PUMP-01',
      assetTypeId: 'type-1',
      locationId: 'location-1',
      manufacturer: '',
      model: '',
      criticality: 'HIGH',
      installedAt: '',
    });
  });

  it('does not carry status or id into the form', () => {
    const values = valuesFromAsset(makeAsset());
    expect(values).not.toHaveProperty('status');
    expect(values).not.toHaveProperty('id');
  });
});

describe('validateEditAssetForm', () => {
  const asset = makeAsset();

  it('accepts the unchanged asset', () => {
    expect(validateEditAssetForm(valuesFromAsset(asset), asset).ok).toBe(true);
  });

  it('requires a tag, trims it, and caps it at 255 characters', () => {
    const base = valuesFromAsset(asset);

    const empty = validateEditAssetForm({ ...base, tag: '   ' }, asset);
    expect(empty).toEqual({ ok: false, errors: { tag: 'Tag is required' } });

    const long = validateEditAssetForm(
      { ...base, tag: 'x'.repeat(256) },
      asset,
    );
    expect(long).toEqual({
      ok: false,
      errors: { tag: 'Tag must be 255 characters or fewer' },
    });

    expect(valid(asset, { tag: '  PUMP-02  ' }).tag).toBe('PUMP-02');
    expect(valid(asset, { tag: 'x'.repeat(255) }).tag).toHaveLength(255);
  });

  it('requires an asset type and a location', () => {
    const result = validateEditAssetForm(
      { ...valuesFromAsset(asset), assetTypeId: '', locationId: '' },
      asset,
    );
    expect(result).toEqual({
      ok: false,
      errors: {
        assetTypeId: 'Asset type is required',
        locationId: 'Location is required',
      },
    });
  });

  it('caps manufacturer and model at 255 characters', () => {
    const result = validateEditAssetForm(
      {
        ...valuesFromAsset(asset),
        manufacturer: 'm'.repeat(256),
        model: 'm'.repeat(256),
      },
      asset,
    );
    expect(result).toEqual({
      ok: false,
      errors: {
        manufacturer: 'Manufacturer must be 255 characters or fewer',
        model: 'Model must be 255 characters or fewer',
      },
    });
  });

  it('rejects a date that is not a real calendar date', () => {
    const base = valuesFromAsset(asset);
    for (const installedAt of ['2024-02-31', '2024-13-01', '15/01/2024', 'x']) {
      expect(validateEditAssetForm({ ...base, installedAt }, asset)).toEqual({
        ok: false,
        errors: { installedAt: 'Enter a valid date' },
      });
    }
    expect(valid(asset, { installedAt: '2024-02-29' }).installedAt).toBe(
      '2024-02-29',
    );
  });

  it('reports clearing a set installed date instead of dropping it silently', () => {
    expect(
      validateEditAssetForm(
        { ...valuesFromAsset(asset), installedAt: '' },
        asset,
      ),
    ).toEqual({ ok: false, errors: { installedAt: INSTALLED_AT_CLEAR_ERROR } });
  });

  it('accepts an empty installed date when the asset never had one', () => {
    const noDate = makeAsset({ installedAt: null });
    expect(validateEditAssetForm(valuesFromAsset(noDate), noDate).ok).toBe(
      true,
    );
  });
});

describe('buildUpdateAssetInput', () => {
  const asset = makeAsset();

  it('is empty when nothing changed', () => {
    expect(buildUpdateAssetInput(valid(asset), asset)).toEqual({});
  });

  it('sends only the fields that changed', () => {
    expect(
      buildUpdateAssetInput(valid(asset, { tag: 'PUMP-02' }), asset),
    ).toEqual({ tag: 'PUMP-02' });

    expect(
      buildUpdateAssetInput(
        valid(asset, {
          assetTypeId: 'type-2',
          locationId: 'location-2',
          criticality: 'LOW',
          manufacturer: 'KSB',
          model: 'Etanorm',
          installedAt: '2025-03-01',
        }),
        asset,
      ),
    ).toEqual({
      assetTypeId: 'type-2',
      locationId: 'location-2',
      criticality: 'LOW',
      manufacturer: 'KSB',
      model: 'Etanorm',
      installedAt: '2025-03-01',
    });
  });

  it('never sends status, id, or a plant, whatever the asset says', () => {
    const decommissioned = makeAsset({ status: 'DECOMMISSIONED' });
    const input = buildUpdateAssetInput(
      valid(decommissioned, { tag: 'OLD-01', locationId: 'location-9' }),
      decommissioned,
    );
    expect(Object.keys(input).sort()).toEqual(['locationId', 'tag']);
    expect(input).not.toHaveProperty('status');
    expect(input).not.toHaveProperty('id');
    expect(input).not.toHaveProperty('plantId');
  });

  it('clears manufacturer and model with null, not an empty string', () => {
    expect(
      buildUpdateAssetInput(
        valid(asset, { manufacturer: '', model: '  ' }),
        asset,
      ),
    ).toEqual({ manufacturer: null, model: null });
  });

  it('does not send manufacturer or model that were null and are still blank', () => {
    const bare = makeAsset({ manufacturer: null, model: null });
    expect(buildUpdateAssetInput(valid(bare), bare)).toEqual({});
  });

  it('leaves a seeded installedAt with a time part untouched when the date is not edited', () => {
    const seeded = makeAsset({ installedAt: '2024-01-15T08:45:00.000Z' });
    expect(
      buildUpdateAssetInput(valid(seeded, { tag: 'PUMP-02' }), seeded),
    ).toEqual({ tag: 'PUMP-02' });
  });

  it('sends installedAt as a plain date and never as null or empty', () => {
    const noDate = makeAsset({ installedAt: null });
    expect(buildUpdateAssetInput(valid(noDate), noDate)).toEqual({});
    expect(
      buildUpdateAssetInput(
        valid(noDate, { installedAt: '2024-05-05' }),
        noDate,
      ),
    ).toEqual({ installedAt: '2024-05-05' });
  });

  it('sends the trimmed tag', () => {
    expect(
      buildUpdateAssetInput(valid(asset, { tag: ' PUMP-03 ' }), asset),
    ).toEqual({ tag: 'PUMP-03' });
  });
});
