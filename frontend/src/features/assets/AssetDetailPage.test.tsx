import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import AssetDetailPage from './AssetDetailPage';
import type { Notification } from '../alerts/api';
import type { WorkOrder } from '../work-orders/api';
import type { Asset } from './api';

function mockSession(roles: string[]) {
  server.use(
    http.get('/auth/me', () =>
      HttpResponse.json({
        id: 'user-1',
        email: 'supervisor@plant.example',
        roles,
      }),
    ),
  );
}

function mockLogoutOk() {
  server.use(
    http.post('/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
}

afterEach(async () => {
  mockLogoutOk();
  await signOut();
});

function renderPage(initialEntries: string[] = ['/app/assets/asset-1']) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={initialEntries}>
          <Routes>
            <Route path="/app/assets/:id" element={<AssetDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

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
    installedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function emptyPage(limit = 20) {
  return { data: [], meta: { page: 1, limit, total: 0, totalPages: 0 } };
}

function mockAssetDetailEndpoints(asset: Asset) {
  server.use(
    http.get(`/assets/${asset.id}`, () => HttpResponse.json(asset)),
    http.get('/asset-types', () =>
      HttpResponse.json({
        data: [{ id: asset.assetTypeId, name: 'Pump', category: 'Mechanical' }],
        meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
      }),
    ),
    http.get('/locations', () =>
      HttpResponse.json({
        data: [
          {
            id: asset.locationId,
            plantId: 'plant-1',
            name: 'Building A',
            parentLocationId: null,
          },
        ],
        meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
      }),
    ),
    http.get(`/assets/${asset.id}/history`, () =>
      HttpResponse.json(emptyPage(10)),
    ),
    http.get('/maintenance-plans', () => HttpResponse.json(emptyPage(20))),
    http.get('/work-orders', () => HttpResponse.json(emptyPage(10))),
    http.get('/notifications', () => HttpResponse.json(emptyPage(5))),
    http.get(`/assets/${asset.id}/telemetry/latest`, () =>
      HttpResponse.json({ message: 'Not found' }, { status: 404 }),
    ),
    http.get(`/assets/${asset.id}/telemetry`, () =>
      HttpResponse.json(emptyPage(120)),
    ),
  );
}

describe('AssetDetailPage', () => {
  it('has no axe violations when loaded (17.1)', async () => {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockAssetDetailEndpoints(makeAsset({}));

    const { container } = renderPage();
    await screen.findByRole('heading', { name: 'PUMP-01' });
    await screen.findByText('No readings received for this asset yet.');
    await screen.findByText('No maintenance plans for this asset.');
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('decommissioning (BL-03)', () => {
    async function openDecommissionConfirmation(
      user: ReturnType<typeof userEvent.setup>,
    ) {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockAssetDetailEndpoints(makeAsset({}));
      renderPage();
      await screen.findByRole('heading', { name: 'PUMP-01' });

      await user.selectOptions(
        await screen.findByLabelText('Change status'),
        'DECOMMISSIONED',
      );
    }

    it('asks for confirmation instead of applying Decommissioned immediately', async () => {
      const user = userEvent.setup();
      let patchCalls = 0;
      server.use(
        http.patch('/assets/asset-1/status', () => {
          patchCalls += 1;
          return HttpResponse.json(makeAsset({ status: 'DECOMMISSIONED' }));
        }),
      );

      await openDecommissionConfirmation(user);

      const dialog = await screen.findByRole('dialog', {
        name: 'Decommission this asset?',
      });
      expect(dialog).toHaveTextContent(/cannot be undone/i);
      expect(dialog).toHaveTextContent(/work orders will be cancelled/i);
      expect(patchCalls).toBe(0);
    });

    it('does not change the status when the confirmation is cancelled', async () => {
      const user = userEvent.setup();
      let patchCalls = 0;
      server.use(
        http.patch('/assets/asset-1/status', () => {
          patchCalls += 1;
          return HttpResponse.json(makeAsset({ status: 'DECOMMISSIONED' }));
        }),
      );

      await openDecommissionConfirmation(user);
      await screen.findByRole('dialog', { name: 'Decommission this asset?' });
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(patchCalls).toBe(0);
    });

    it('sends the DECOMMISSIONED status only after the user confirms', async () => {
      const user = userEvent.setup();
      const bodies: unknown[] = [];
      server.use(
        http.patch('/assets/asset-1/status', async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json(makeAsset({ status: 'DECOMMISSIONED' }));
        }),
      );

      await openDecommissionConfirmation(user);
      await screen.findByRole('dialog', { name: 'Decommission this asset?' });
      await user.click(screen.getByRole('button', { name: 'Decommission' }));

      await waitFor(() =>
        expect(bodies).toEqual([{ status: 'DECOMMISSIONED' }]),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
    });

    it('applies non-destructive status changes immediately, without a dialog', async () => {
      const user = userEvent.setup();
      const bodies: unknown[] = [];
      server.use(
        http.patch('/assets/asset-1/status', async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json(makeAsset({ status: 'UNDER_MAINTENANCE' }));
        }),
      );
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockAssetDetailEndpoints(makeAsset({}));
      renderPage();
      await screen.findByRole('heading', { name: 'PUMP-01' });

      await user.selectOptions(
        await screen.findByLabelText('Change status'),
        'UNDER_MAINTENANCE',
      );

      await waitFor(() =>
        expect(bodies).toEqual([{ status: 'UNDER_MAINTENANCE' }]),
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('diagnostic note (P2-4)', () => {
    function makeWorkOrder(overrides: Partial<WorkOrder> = {}): WorkOrder {
      return {
        id: 'wo-1',
        assetId: 'asset-1',
        maintenancePlanId: null,
        status: 'OPEN',
        source: 'AUTO',
        priority: 'HIGH',
        assignedToUserId: null,
        description: 'Investigate vibration',
        openedAt: '2026-01-01T00:00:00.000Z',
        assignedAt: null,
        startedAt: null,
        completedAt: null,
        cancelledAt: null,
        totalCost: null,
        aiNote: null,
        blockReason: null,
        parts: [],
        ...overrides,
      };
    }

    function makeNotification(
      overrides: Partial<Notification> = {},
    ): Notification {
      return {
        id: 'n-1',
        type: 'CRITICAL_ASSET',
        relatedEntityType: 'ASSET',
        relatedEntityId: 'asset-1',
        message: 'PUMP-01 is critical',
        aiNote: null,
        status: 'UNREAD',
        createdAt: '2026-01-01T00:00:00.000Z',
        resolvedAt: null,
        resolvedByUserId: null,
        ...overrides,
      };
    }

    function page<T>(data: T[], limit = 5) {
      return {
        data,
        meta: { page: 1, limit, total: data.length, totalPages: 1 },
      };
    }

    /**
     * Serves the AI-note probe queries (unfiltered work orders, notifications
     * for the asset) and records the query strings the page sent. The
     * COMPLETED-only history query on the same endpoint stays empty.
     */
    async function renderWithRecords(
      workOrders: WorkOrder[],
      notifications: Notification[],
    ) {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockAssetDetailEndpoints(makeAsset({}));

      const probeQueries: { workOrders: string[]; notifications: string[] } = {
        workOrders: [],
        notifications: [],
      };
      server.use(
        http.get('/work-orders', ({ request }) => {
          const url = new URL(request.url);
          if (url.searchParams.has('status')) {
            return HttpResponse.json(emptyPage(10));
          }
          probeQueries.workOrders.push(url.search);
          return HttpResponse.json(page(workOrders));
        }),
        http.get('/notifications', ({ request }) => {
          probeQueries.notifications.push(new URL(request.url).search);
          return HttpResponse.json(page(notifications));
        }),
      );

      const view = renderPage();
      await screen.findByRole('heading', { name: 'PUMP-01' });
      // Both probes must have been served and settled before asserting
      // that a note is absent, otherwise "not shown" passes vacuously.
      await waitFor(() => {
        expect(probeQueries.workOrders).toHaveLength(1);
        expect(probeQueries.notifications).toHaveLength(1);
      });
      await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
      return { ...view, probeQueries };
    }

    const NOTE_HEADING = 'Diagnostic note';

    it('shows the note of an active work order', async () => {
      await renderWithRecords(
        [makeWorkOrder({ status: 'IN_PROGRESS', aiNote: 'Bearing wear.' })],
        [],
      );

      expect(screen.getByText(NOTE_HEADING)).toBeInTheDocument();
      expect(screen.getByText('Bearing wear.')).toBeInTheDocument();
    });

    it('shows the note of an unread notification', async () => {
      await renderWithRecords(
        [],
        [makeNotification({ status: 'UNREAD', aiNote: 'Overheating.' })],
      );

      expect(screen.getByText('Overheating.')).toBeInTheDocument();
    });

    it('shows the note of an acknowledged notification (still active by domain rules)', async () => {
      await renderWithRecords(
        [],
        [makeNotification({ status: 'ACKNOWLEDGED', aiNote: 'Seal leak.' })],
      );

      expect(screen.getByText('Seal leak.')).toBeInTheDocument();
    });

    it.each(['COMPLETED', 'CANCELLED'] as const)(
      'does not show the note of a %s work order',
      async (status) => {
        await renderWithRecords(
          [makeWorkOrder({ status, aiNote: 'Stale work order note.' })],
          [],
        );

        expect(screen.queryByText(NOTE_HEADING)).not.toBeInTheDocument();
        expect(
          screen.queryByText('Stale work order note.'),
        ).not.toBeInTheDocument();
      },
    );

    it('does not show the note of a resolved notification', async () => {
      await renderWithRecords(
        [],
        [
          makeNotification({
            status: 'RESOLVED',
            resolvedAt: '2026-01-02T00:00:00.000Z',
            aiNote: 'Stale notification note.',
          }),
        ],
      );

      expect(screen.queryByText(NOTE_HEADING)).not.toBeInTheDocument();
      expect(
        screen.queryByText('Stale notification note.'),
      ).not.toBeInTheDocument();
    });

    it('shows no panel when no record has a note', async () => {
      await renderWithRecords(
        [makeWorkOrder({ status: 'OPEN', aiNote: null })],
        [makeNotification({ status: 'UNREAD', aiNote: null })],
      );

      expect(screen.queryByText(NOTE_HEADING)).not.toBeInTheDocument();
    });

    it('shows no panel when the asset has no work orders or notifications', async () => {
      await renderWithRecords([], []);

      expect(screen.queryByText(NOTE_HEADING)).not.toBeInTheDocument();
    });

    it('picks the first eligible work order, skipping newer inactive and note-less ones', async () => {
      await renderWithRecords(
        [
          makeWorkOrder({ id: 'wo-1', status: 'COMPLETED', aiNote: 'Done.' }),
          makeWorkOrder({ id: 'wo-2', status: 'CANCELLED', aiNote: 'Void.' }),
          makeWorkOrder({ id: 'wo-3', status: 'ASSIGNED', aiNote: null }),
          makeWorkOrder({ id: 'wo-4', status: 'BLOCKED', aiNote: 'Waiting.' }),
          makeWorkOrder({ id: 'wo-5', status: 'OPEN', aiNote: 'Later.' }),
        ],
        [makeNotification({ status: 'UNREAD', aiNote: 'Notification.' })],
      );

      expect(screen.getByText('Waiting.')).toBeInTheDocument();
      expect(screen.queryByText('Done.')).not.toBeInTheDocument();
      expect(screen.queryByText('Void.')).not.toBeInTheDocument();
      expect(screen.queryByText('Later.')).not.toBeInTheDocument();
      expect(screen.queryByText('Notification.')).not.toBeInTheDocument();
    });

    it('falls back to an active notification when no work order is eligible', async () => {
      await renderWithRecords(
        [makeWorkOrder({ status: 'COMPLETED', aiNote: 'Done.' })],
        [
          makeNotification({
            id: 'n-1',
            status: 'RESOLVED',
            aiNote: 'Resolved note.',
          }),
          makeNotification({
            id: 'n-2',
            status: 'ACKNOWLEDGED',
            aiNote: 'Active note.',
          }),
        ],
      );

      expect(screen.getByText('Active note.')).toBeInTheDocument();
      expect(screen.queryByText('Done.')).not.toBeInTheDocument();
      expect(screen.queryByText('Resolved note.')).not.toBeInTheDocument();
    });

    it('keeps the same probe requests (unfiltered, five most recent)', async () => {
      const { probeQueries } = await renderWithRecords([], []);

      expect(probeQueries.workOrders).toEqual(['?assetId=asset-1&limit=5']);
      expect(probeQueries.notifications).toEqual([
        '?relatedEntityId=asset-1&limit=5',
      ]);
    });
  });
  describe('editing an asset', () => {
    const PLANTS = {
      data: [{ id: 'plant-1', name: 'North Plant', address: null }],
      meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
    };

    /** The detail endpoint serves `current`, and PATCH merges into it. */
    function mockEditableAsset(initial: Asset) {
      const state = {
        current: initial,
        plantRequests: 0,
        patchBodies: [] as unknown[],
      };
      mockAssetDetailEndpoints(initial);
      server.use(
        http.get('/assets/asset-1', () => HttpResponse.json(state.current)),
        http.get('/plants', () => {
          state.plantRequests += 1;
          return HttpResponse.json(PLANTS);
        }),
        http.patch('/assets/asset-1', async ({ request }) => {
          const body = (await request.json()) as Partial<Asset>;
          state.patchBodies.push(body);
          state.current = { ...state.current, ...body };
          return HttpResponse.json(state.current);
        }),
      );
      return state;
    }

    it('shows manufacturer, model and installed date to every role', async () => {
      mockSession(['VIEWER']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockAssetDetailEndpoints(
        makeAsset({ installedAt: '2024-01-15T00:00:00.000Z' }),
      );
      renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      expect(await screen.findByText('Grundfos')).toBeInTheDocument();
      expect(screen.getByText('CR 15')).toBeInTheDocument();
      expect(screen.getByText('15 Jan 2024')).toBeInTheDocument();
    });

    it('shows a dash for details the asset does not have', async () => {
      mockSession(['VIEWER']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockAssetDetailEndpoints(
        makeAsset({ manufacturer: null, model: null, installedAt: null }),
      );
      renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      const dashes = await screen.findAllByText('—');
      expect(dashes.filter((node) => node.tagName === 'DD')).toHaveLength(3);
    });

    it.each(['ADMIN', 'SUPERVISOR'])('offers Edit to a %s', async (role) => {
      mockSession([role]);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockAssetDetailEndpoints(makeAsset({}));
      renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      expect(
        await screen.findByRole('button', { name: 'Edit' }),
      ).toBeInTheDocument();
    });

    it.each(['TECHNICIAN', 'VIEWER'])(
      'does not offer Edit to a %s',
      async (role) => {
        mockSession([role]);
        await signIn({ accessToken: 'token', refreshToken: 'refresh' });
        mockAssetDetailEndpoints(makeAsset({}));
        renderPage();

        await screen.findByRole('heading', { name: 'PUMP-01' });
        await screen.findByText('No maintenance plans for this asset.');
        expect(
          screen.queryByRole('button', { name: 'Edit' }),
        ).not.toBeInTheDocument();
      },
    );

    it('loads the plant and option lists only once Edit is opened', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      const state = mockEditableAsset(makeAsset({}));
      renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      expect(state.plantRequests).toBe(0);

      await user.click(await screen.findByRole('button', { name: 'Edit' }));
      await screen.findByRole('dialog', { name: 'Edit PUMP-01' });

      await waitFor(() => expect(state.plantRequests).toBe(1));
      expect(await screen.findByText('Plant: North Plant')).toBeInTheDocument();
    });

    it('saves an edit, refreshes the page and confirms it', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      const state = mockEditableAsset(makeAsset({}));
      renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      await user.click(await screen.findByRole('button', { name: 'Edit' }));
      await screen.findByRole('dialog', { name: 'Edit PUMP-01' });

      const tag = screen.getByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      const manufacturer = screen.getByLabelText('Manufacturer');
      await user.clear(manufacturer);
      await user.type(manufacturer, 'KSB');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      expect(
        await screen.findByRole('heading', { name: 'PUMP-02' }),
      ).toBeInTheDocument();
      expect(await screen.findByText('KSB')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('PUMP-02 updated.');
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(state.patchBodies).toEqual([
        { tag: 'PUMP-02', manufacturer: 'KSB' },
      ]);
    });

    it('keeps the dialog open with the error when the tag is taken', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockEditableAsset(makeAsset({}));
      server.use(
        http.patch('/assets/asset-1', () =>
          HttpResponse.json(
            {
              statusCode: 409,
              error: 'Conflict',
              message: 'A record with these details already exists',
            },
            { status: 409 },
          ),
        ),
      );
      renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      await user.click(await screen.findByRole('button', { name: 'Edit' }));
      const tag = await screen.findByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      expect(
        await screen.findByText('An asset with this tag already exists.'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('dialog', { name: 'Edit PUMP-01' }),
      ).toBeVisible();
      expect(
        screen.getByRole('heading', { name: 'PUMP-01' }),
      ).toBeInTheDocument();
      expect(screen.queryByText('PUMP-02 updated.')).not.toBeInTheDocument();
    });

    it('still allows editing details of a decommissioned asset but never its status', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      const state = mockEditableAsset(makeAsset({ status: 'DECOMMISSIONED' }));
      renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      expect(screen.queryByLabelText('Change status')).not.toBeInTheDocument();

      await user.click(await screen.findByRole('button', { name: 'Edit' }));
      const dialog = await screen.findByRole('dialog', {
        name: 'Edit PUMP-01',
      });
      expect(dialog).toHaveTextContent(/decommissioned is permanent/i);

      const model = screen.getByLabelText('Model');
      await user.clear(model);
      await user.type(model, 'CR 20');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() =>
        expect(state.patchBodies).toEqual([{ model: 'CR 20' }]),
      );
      expect(state.current.status).toBe('DECOMMISSIONED');
    });

    it('has no axe violations with the edit dialog open (17.1)', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockEditableAsset(makeAsset({}));
      const { container } = renderPage();

      await screen.findByRole('heading', { name: 'PUMP-01' });
      await user.click(await screen.findByRole('button', { name: 'Edit' }));
      await screen.findByRole('dialog', { name: 'Edit PUMP-01' });
      await screen.findByText('Plant: North Plant');
      expect(await axe(container)).toHaveNoViolations();
    });
  });
});
