import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, delay, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import type { Asset } from './api';
import { EditAssetDialog, type EditAssetDialogProps } from './EditAssetDialog';

const ASSET_TYPE_OPTIONS = [
  { value: 'type-1', label: 'Pump (Mechanical)' },
  { value: 'type-2', label: 'Motor (Electrical)' },
];
const LOCATION_OPTIONS = [
  { value: 'location-1', label: 'Building A (North Plant)' },
  { value: 'location-2', label: 'Building B (South Plant)' },
];
const PLANT_NAMES = new Map([
  ['location-1', 'North Plant'],
  ['location-2', 'South Plant'],
]);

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

function renderDialog(
  asset: Asset = makeAsset(),
  props: Partial<EditAssetDialogProps> = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <EditAssetDialog
        open
        onClose={onClose}
        onSaved={onSaved}
        asset={asset}
        assetTypeOptions={ASSET_TYPE_OPTIONS}
        locationOptions={LOCATION_OPTIONS}
        plantNameByLocationId={PLANT_NAMES}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { ...view, queryClient, invalidate, onClose, onSaved };
}

/** Records PATCH /assets/asset-1 bodies and answers with the merged asset. */
function mockPatchOk(asset: Asset = makeAsset()) {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.patch('/assets/asset-1', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json({ ...asset, ...body });
    }),
  );
  return bodies;
}

function mockPatchError(status: number, body: Record<string, unknown>) {
  server.use(
    http.patch('/assets/asset-1', () => HttpResponse.json(body, { status })),
  );
}

async function save(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
}

describe('EditAssetDialog', () => {
  it('has no axe violations when open (17.1)', async () => {
    const { container } = renderDialog();
    await screen.findByRole('dialog');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders nothing without an asset', () => {
    renderDialog(undefined, { asset: null });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  describe('prefill and read-only context', () => {
    it('is titled with the tag and prefilled from the asset', async () => {
      renderDialog();

      expect(
        await screen.findByRole('dialog', { name: 'Edit PUMP-01' }),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Tag')).toHaveValue('PUMP-01');
      expect(screen.getByLabelText('Asset type')).toHaveValue(
        'Pump (Mechanical)',
      );
      expect(screen.getByLabelText('Location')).toHaveValue(
        'Building A (North Plant)',
      );
      expect(screen.getByLabelText('Criticality')).toHaveValue('HIGH');
      expect(screen.getByLabelText('Manufacturer')).toHaveValue('Grundfos');
      expect(screen.getByLabelText('Model')).toHaveValue('CR 15');
      expect(screen.getByLabelText('Installed on')).toHaveValue('2024-01-15');
    });

    it('shows the status as read-only and offers no way to edit it', async () => {
      renderDialog();
      const dialog = await screen.findByRole('dialog');

      expect(dialog).toHaveTextContent(/status can’t be changed here/i);
      expect(
        within(dialog).queryByLabelText(/status/i),
      ).not.toBeInTheDocument();
    });

    it('explains that a decommissioned status is permanent', async () => {
      renderDialog(makeAsset({ status: 'DECOMMISSIONED' }));
      const dialog = await screen.findByRole('dialog');

      expect(dialog).toHaveTextContent(/decommissioned is permanent/i);
      // The details stay editable: the backend has no rule against it.
      expect(screen.getByLabelText('Tag')).toBeEnabled();
    });

    it('shows the plant the location belongs to and follows a change of location', async () => {
      const user = userEvent.setup();
      renderDialog();

      expect(await screen.findByText('Plant: North Plant')).toBeInTheDocument();

      await user.click(screen.getByLabelText('Location'));
      await user.click(
        await screen.findByRole('option', { name: 'Building B (South Plant)' }),
      );

      expect(await screen.findByText('Plant: South Plant')).toBeInTheDocument();
    });

    it('prefills empty optional fields when the asset has none', async () => {
      renderDialog(
        makeAsset({ manufacturer: null, model: null, installedAt: null }),
      );
      await screen.findByRole('dialog');

      expect(screen.getByLabelText('Manufacturer')).toHaveValue('');
      expect(screen.getByLabelText('Model')).toHaveValue('');
      expect(screen.getByLabelText('Installed on')).toHaveValue('');
    });
  });

  describe('saving', () => {
    it('sends only the changed fields, then refreshes data and closes', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      const { onClose, onSaved, queryClient, invalidate } = renderDialog();

      const tag = await screen.findByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      await save(user);

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(bodies).toEqual([{ tag: 'PUMP-02' }]);
      expect(onSaved).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'asset-1', tag: 'PUMP-02' }),
      );
      expect(queryClient.getQueryData(['assets', 'detail', 'asset-1'])).toEqual(
        expect.objectContaining({ tag: 'PUMP-02' }),
      );
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['assets'] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['audit'] });
    });

    it('can change every editable field at once', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      renderDialog();

      await screen.findByRole('dialog');
      await user.click(screen.getByLabelText('Asset type'));
      await user.click(
        await screen.findByRole('option', { name: 'Motor (Electrical)' }),
      );
      await user.click(screen.getByLabelText('Location'));
      await user.click(
        await screen.findByRole('option', { name: 'Building B (South Plant)' }),
      );
      await user.selectOptions(screen.getByLabelText('Criticality'), 'LOW');
      const manufacturer = screen.getByLabelText('Manufacturer');
      await user.clear(manufacturer);
      await user.type(manufacturer, 'KSB');
      const model = screen.getByLabelText('Model');
      await user.clear(model);
      await user.type(model, 'Etanorm');
      const installed = screen.getByLabelText('Installed on');
      await user.clear(installed);
      await user.type(installed, '2025-03-01');
      const tag = screen.getByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, ' MOTOR-01 ');
      await save(user);

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({
        assetTypeId: 'type-2',
        locationId: 'location-2',
        criticality: 'LOW',
        manufacturer: 'KSB',
        model: 'Etanorm',
        installedAt: '2025-03-01',
        tag: 'MOTOR-01',
      });
      expect(bodies[0]).not.toHaveProperty('status');
      expect(bodies[0]).not.toHaveProperty('id');
    });

    it('clears manufacturer and model with null', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      renderDialog();

      await user.clear(await screen.findByLabelText('Manufacturer'));
      await user.clear(screen.getByLabelText('Model'));
      await save(user);

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({ manufacturer: null, model: null });
    });

    it('closes without a request when nothing changed', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      const { onClose, onSaved } = renderDialog();

      await screen.findByRole('dialog');
      await save(user);

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(bodies).toEqual([]);
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('cancels without a request', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      const { onClose } = renderDialog();

      const tag = await screen.findByLabelText('Tag');
      await user.type(tag, 'X');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(bodies).toEqual([]);
    });

    it('shows a saving state and cannot be dismissed while the request is in flight', async () => {
      const user = userEvent.setup();
      server.use(
        http.patch('/assets/asset-1', async () => {
          await delay(300);
          return HttpResponse.json(makeAsset({ tag: 'PUMP-02' }));
        }),
      );
      const { onClose } = renderDialog();

      const tag = await screen.findByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      await save(user);

      const saveButton = screen.getByRole('button', { name: /save changes/i });
      expect(saveButton).toBeDisabled();
      expect(saveButton).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

      // Every dismiss path is blocked while saving: the X button...
      await user.click(screen.getByRole('button', { name: 'Close' }));
      expect(onClose).not.toHaveBeenCalled();
      // ...and Escape from inside the dialog.
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });
  });

  describe('validation', () => {
    it('requires a tag, focuses it, and sends nothing', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      renderDialog();

      await user.clear(await screen.findByLabelText('Tag'));
      await save(user);

      expect(await screen.findByText('Tag is required')).toBeInTheDocument();
      expect(screen.getByLabelText('Tag')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      await waitFor(() => expect(screen.getByLabelText('Tag')).toHaveFocus());
      expect(bodies).toEqual([]);
    });

    it('clears a field’s error as soon as it is edited', async () => {
      const user = userEvent.setup();
      renderDialog();

      const tag = await screen.findByLabelText('Tag');
      await user.clear(tag);
      await save(user);
      await screen.findByText('Tag is required');

      await user.type(tag, 'P');
      expect(screen.queryByText('Tag is required')).not.toBeInTheDocument();
    });

    it('rejects clearing an installed date that is already set', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      renderDialog();

      await user.clear(await screen.findByLabelText('Installed on'));
      await save(user);

      expect(await screen.findByRole('dialog')).toHaveTextContent(
        /can be changed but not removed/i,
      );
      expect(screen.getByLabelText('Installed on')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(bodies).toEqual([]);
    });

    it('rejects over-long values before calling the API', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      renderDialog();

      const model = await screen.findByLabelText('Model');
      await user.clear(model);
      await user.click(model);
      await user.paste('m'.repeat(256));
      await save(user);

      expect(
        await screen.findByText('Model must be 255 characters or fewer'),
      ).toBeInTheDocument();
      expect(bodies).toEqual([]);
    });
  });

  describe('server errors', () => {
    async function submitTagChange(user: ReturnType<typeof userEvent.setup>) {
      const tag = await screen.findByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      await save(user);
    }

    it('reports a duplicate tag on the tag field and keeps the dialog open', async () => {
      const user = userEvent.setup();
      mockPatchError(409, {
        statusCode: 409,
        error: 'Conflict',
        message: 'A record with these details already exists',
      });
      const { onClose, onSaved } = renderDialog();

      await submitTagChange(user);

      expect(
        await screen.findByText('An asset with this tag already exists.'),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Tag')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      await waitFor(() => expect(screen.getByLabelText('Tag')).toHaveFocus());
      expect(onClose).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('lets the user fix the tag and save again after a conflict', async () => {
      const user = userEvent.setup();
      mockPatchError(409, {
        statusCode: 409,
        message: 'A record with these details already exists',
      });
      const { onClose } = renderDialog();

      await submitTagChange(user);
      await screen.findByText('An asset with this tag already exists.');

      const bodies = mockPatchOk();
      const tag = screen.getByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-03');
      await save(user);

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(bodies).toEqual([{ tag: 'PUMP-03' }]);
    });

    it('maps a deleted asset type to the asset type field', async () => {
      const user = userEvent.setup();
      mockPatchError(404, {
        statusCode: 404,
        error: 'Not Found',
        message: 'Asset type type-2 not found',
      });
      renderDialog();

      await screen.findByRole('dialog');
      await user.click(screen.getByLabelText('Asset type'));
      await user.click(
        await screen.findByRole('option', { name: 'Motor (Electrical)' }),
      );
      await save(user);

      expect(
        await screen.findByText(
          'This asset type no longer exists. Choose another.',
        ),
      ).toBeInTheDocument();
    });

    it('maps a deleted location to the location field', async () => {
      const user = userEvent.setup();
      mockPatchError(404, {
        statusCode: 404,
        error: 'Not Found',
        message: 'Location location-2 not found',
      });
      renderDialog();

      await screen.findByRole('dialog');
      await user.click(screen.getByLabelText('Location'));
      await user.click(
        await screen.findByRole('option', { name: 'Building B (South Plant)' }),
      );
      await save(user);

      expect(
        await screen.findByText(
          'This location no longer exists. Choose another.',
        ),
      ).toBeInTheDocument();
    });

    it('reports an asset that no longer exists as a form-level error', async () => {
      const user = userEvent.setup();
      mockPatchError(404, {
        statusCode: 404,
        error: 'Not Found',
        message: 'Asset asset-1 not found',
      });
      const { onClose } = renderDialog();

      await submitTagChange(user);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'This asset no longer exists. Close this dialog to refresh.',
      );
      expect(onClose).not.toHaveBeenCalled();
    });

    it('shows a backend validation message on the field it names', async () => {
      const user = userEvent.setup();
      mockPatchError(400, {
        statusCode: 400,
        error: 'Bad Request',
        message: ['installedAt must be a valid ISO 8601 date string'],
      });
      renderDialog();

      const installed = await screen.findByLabelText('Installed on');
      await user.clear(installed);
      await user.type(installed, '2025-03-01');
      await save(user);

      expect(
        await screen.findByText('must be a valid ISO 8601 date string'),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Installed on')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
    });

    it('shows a permission error without touching the form', async () => {
      const user = userEvent.setup();
      mockPatchError(403, { statusCode: 403, message: 'Forbidden' });
      renderDialog();

      await submitTagChange(user);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'You do not have permission to do this.',
      );
      expect(screen.getByLabelText('Tag')).toHaveValue('PUMP-02');
    });

    it('shows a server error with its request id', async () => {
      const user = userEvent.setup();
      mockPatchError(500, {
        statusCode: 500,
        message: 'Internal server error',
        requestId: 'req-42',
      });
      renderDialog();

      await submitTagChange(user);

      expect(await screen.findByRole('alert')).toHaveTextContent('req-42');
    });

    it('shows a connection error when the server cannot be reached', async () => {
      const user = userEvent.setup();
      server.use(http.patch('/assets/asset-1', () => HttpResponse.error()));
      renderDialog();

      await submitTagChange(user);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        /unable to reach the server/i,
      );
    });
  });

  describe('relationships and reference data', () => {
    it('keeps the current type and location selected when they are not in the option lists', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      renderDialog(
        makeAsset({ assetTypeId: 'type-99', locationId: 'loc-99' }),
        {
          plantNameByLocationId: new Map(),
        },
      );

      expect(await screen.findByLabelText('Asset type')).toHaveValue(
        'Current asset type',
      );
      expect(screen.getByLabelText('Location')).toHaveValue('Current location');

      // Saving an unrelated change must not disturb either relationship.
      const tag = screen.getByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      await save(user);

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({ tag: 'PUMP-02' });
    });

    it('disables the type and location pickers while they load', async () => {
      renderDialog(undefined, { referenceData: 'loading' });

      expect(await screen.findByLabelText('Asset type')).toBeDisabled();
      expect(screen.getByLabelText('Location')).toBeDisabled();
      expect(screen.getByLabelText('Tag')).toBeEnabled();
    });

    it('stays usable and says so when the type and location lists fail to load', async () => {
      const user = userEvent.setup();
      const bodies = mockPatchOk();
      renderDialog(undefined, {
        referenceData: 'error',
        assetTypeOptions: [],
        locationOptions: [],
      });

      expect(
        await screen.findByText(
          /couldn’t be loaded, so only the current ones/i,
        ),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Asset type')).toBeEnabled();

      await user.selectOptions(
        screen.getByLabelText('Criticality'),
        'CRITICAL',
      );
      await save(user);

      await waitFor(() => expect(bodies).toHaveLength(1));
      expect(bodies[0]).toEqual({ criticality: 'CRITICAL' });
    });
  });
});
