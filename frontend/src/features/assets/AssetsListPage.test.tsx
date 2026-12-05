import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import AssetsListPage from './AssetsListPage';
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

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/app/assets']}>
        <AssetsListPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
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

function mockReferenceEndpoints() {
  server.use(
    http.get('/asset-types', () =>
      HttpResponse.json({
        data: [{ id: 'type-1', name: 'Pump', category: 'Mechanical' }],
        meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
      }),
    ),
    http.get('/locations', () =>
      HttpResponse.json({
        data: [
          {
            id: 'location-1',
            plantId: 'plant-1',
            name: 'Building A',
            parentLocationId: null,
          },
        ],
        meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
      }),
    ),
  );
}

describe('AssetsListPage', () => {
  it('has no axe violations when the list is loaded (17.1)', async () => {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockReferenceEndpoints();

    server.use(
      http.get('/assets', () =>
        HttpResponse.json({
          data: [makeAsset({})],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    const { container } = renderPage();
    await screen.findByRole('row', { name: /PUMP-01/ }, { timeout: 5000 });
    expect(await axe(container)).toHaveNoViolations();
  });
  describe('editing an asset', () => {
    function renderWithRoutes() {
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      return render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={['/app/assets']}>
            <Routes>
              <Route path="/app/assets" element={<AssetsListPage />} />
              <Route path="/assets/:id" element={<p>Asset detail route</p>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    }

    /** The list endpoint serves `current`, and PATCH merges into it. */
    function mockEditableList(initial: Asset[]) {
      const state = {
        assets: initial,
        patchBodies: [] as { id: string; body: unknown }[],
      };
      mockReferenceEndpoints();
      server.use(
        http.get('/plants', () =>
          HttpResponse.json({
            data: [{ id: 'plant-1', name: 'North Plant', address: null }],
            meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
          }),
        ),
        http.get('/assets', () =>
          HttpResponse.json({
            data: state.assets,
            meta: {
              page: 1,
              limit: 20,
              total: state.assets.length,
              totalPages: 1,
            },
          }),
        ),
        http.patch('/assets/:id', async ({ params, request }) => {
          const body = (await request.json()) as Partial<Asset>;
          state.patchBodies.push({ id: String(params.id), body });
          state.assets = state.assets.map((asset) =>
            asset.id === params.id ? { ...asset, ...body } : asset,
          );
          return HttpResponse.json(
            state.assets.find((asset) => asset.id === params.id),
          );
        }),
      );
      return state;
    }

    it.each(['ADMIN', 'SUPERVISOR'])(
      'shows an Edit action per row to a %s',
      async (role) => {
        mockSession([role]);
        await signIn({ accessToken: 'token', refreshToken: 'refresh' });
        mockEditableList([
          makeAsset({}),
          makeAsset({ id: 'asset-2', tag: 'FAN-01' }),
        ]);
        renderWithRoutes();

        expect(
          await screen.findByRole('button', { name: 'Edit asset PUMP-01' }),
        ).toBeInTheDocument();
        expect(
          screen.getByRole('button', { name: 'Edit asset FAN-01' }),
        ).toBeInTheDocument();
      },
    );

    it.each(['TECHNICIAN', 'VIEWER'])('hides Edit from a %s', async (role) => {
      mockSession([role]);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockEditableList([makeAsset({})]);
      renderWithRoutes();

      await screen.findByRole('row', { name: /PUMP-01/ }, { timeout: 5000 });
      expect(
        screen.queryByRole('button', { name: /^Edit asset/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Open asset PUMP-01' }),
      ).toBeInTheDocument();
    });

    it('opens the dialog for that row without navigating to the asset', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockEditableList([
        makeAsset({}),
        makeAsset({ id: 'asset-2', tag: 'FAN-01', manufacturer: 'Ziehl' }),
      ]);
      renderWithRoutes();

      await user.click(
        await screen.findByRole('button', { name: 'Edit asset FAN-01' }),
      );

      const dialog = await screen.findByRole('dialog', { name: 'Edit FAN-01' });
      expect(within(dialog).getByLabelText('Manufacturer')).toHaveValue(
        'Ziehl',
      );
      expect(screen.queryByText('Asset detail route')).not.toBeInTheDocument();
    });

    it('saves an edit, refreshes the list and confirms it', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      const state = mockEditableList([
        makeAsset({}),
        makeAsset({ id: 'asset-2', tag: 'FAN-01' }),
      ]);
      renderWithRoutes();

      await user.click(
        await screen.findByRole('button', { name: 'Edit asset PUMP-01' }),
      );
      await screen.findByRole('dialog', { name: 'Edit PUMP-01' });
      const tag = screen.getByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      await user.selectOptions(screen.getByLabelText('Criticality'), 'LOW');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      expect(
        await screen.findByRole('row', { name: /PUMP-02/ }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('row', { name: /PUMP-01/ }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('PUMP-02 updated.');
      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(state.patchBodies).toEqual([
        { id: 'asset-1', body: { tag: 'PUMP-02', criticality: 'LOW' } },
      ]);
    });

    it('does not show a stale success message when another edit is started', async () => {
      const user = userEvent.setup();
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockEditableList([makeAsset({})]);
      renderWithRoutes();

      await user.click(
        await screen.findByRole('button', { name: 'Edit asset PUMP-01' }),
      );
      await screen.findByRole('dialog', { name: 'Edit PUMP-01' });
      const tag = screen.getByLabelText('Tag');
      await user.clear(tag);
      await user.type(tag, 'PUMP-02');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));
      await screen.findByText('PUMP-02 updated.');

      await user.click(
        await screen.findByRole('button', { name: 'Edit asset PUMP-02' }),
      );
      expect(screen.queryByText('PUMP-02 updated.')).not.toBeInTheDocument();
    });
  });
});
