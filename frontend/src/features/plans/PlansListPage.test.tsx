import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import PlansListPage from './PlansListPage';
import type { Asset } from '../assets/api';
import type { MaintenancePlan } from './api';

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

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
}

function PlanDetailProbe() {
  const { id } = useParams<{ id: string }>();
  return <p>Plan detail route: {id}</p>;
}

function renderPage(url = '/app/plans') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route
            path="/app/plans"
            element={
              <>
                <PlansListPage />
                <LocationProbe />
              </>
            }
          />
          <Route path="/plans/:id" element={<PlanDetailProbe />} />
        </Routes>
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

function makePlan(overrides: Partial<MaintenancePlan> = {}): MaintenancePlan {
  return {
    id: 'plan-1',
    assetId: 'asset-1',
    name: 'Quarterly lubrication',
    intervalDays: 90,
    lastCompletedAt: null,
    nextDueAt: '2026-12-01T00:00:00.000Z',
    active: true,
    ...overrides,
  };
}

describe('PlansListPage', () => {
  it('has no axe violations when the list is loaded (17.1)', async () => {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    server.use(
      http.get('/assets', () =>
        HttpResponse.json({
          data: [makeAsset({})],
          meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
        }),
      ),
      http.get('/maintenance-plans', () =>
        HttpResponse.json({
          data: [makePlan({})],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    const { container } = renderPage();
    await screen.findByRole(
      'row',
      { name: /Quarterly lubrication/ },
      { timeout: 5000 },
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows the asset tag, not the raw id, for assets beyond the first page of assets', async () => {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    server.use(
      http.get('/assets', ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 1);
        const asset =
          page === 1
            ? makeAsset({ id: 'asset-1', tag: 'PUMP-01' })
            : makeAsset({ id: 'asset-101', tag: 'VALVE-101' });
        return HttpResponse.json({
          data: [asset],
          meta: { page, limit: 100, total: 101, totalPages: 2 },
        });
      }),
      http.get('/maintenance-plans', () =>
        HttpResponse.json({
          data: [makePlan({ assetId: 'asset-101' })],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    renderPage();
    const row = await screen.findByRole(
      'row',
      { name: /Quarterly lubrication/ },
      { timeout: 5000 },
    );
    await waitFor(() => expect(row).toHaveTextContent('VALVE-101'));
    expect(row).not.toHaveTextContent('asset-101');
  });

  describe('delete', () => {
    const LUBE = makePlan({ id: 'plan-1', name: 'Quarterly lubrication' });
    const SEALS = makePlan({ id: 'plan-2', name: 'Seal inspection' });

    /** In-memory stand-in for the API so list refreshes can be asserted. */
    function mockApi(
      initial: MaintenancePlan[],
      workOrderCounts: Record<string, number> = {},
    ) {
      const store = initial.map((plan) => ({ ...plan }));
      server.use(
        http.get('/assets', () =>
          HttpResponse.json({
            data: [makeAsset({})],
            meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
          }),
        ),
        http.get('/maintenance-plans', ({ request }) => {
          const url = new URL(request.url);
          const page = Number(url.searchParams.get('page') ?? 1);
          const limit = 2;
          return HttpResponse.json({
            data: store.slice((page - 1) * limit, page * limit),
            meta: {
              page,
              limit,
              total: store.length,
              totalPages: Math.max(1, Math.ceil(store.length / limit)),
            },
          });
        }),
        http.get('/work-orders', ({ request }) => {
          const planId = new URL(request.url).searchParams.get(
            'maintenancePlanId',
          );
          return HttpResponse.json({
            data: [],
            meta: {
              page: 1,
              limit: 1,
              total: workOrderCounts[planId ?? ''] ?? 0,
              totalPages: 1,
            },
          });
        }),
        http.delete('/maintenance-plans/:id', ({ params }) => {
          const index = store.findIndex((plan) => plan.id === params.id);
          store.splice(index, 1);
          return new HttpResponse(null, { status: 200 });
        }),
      );
      return { store };
    }

    async function signInAs(role: string) {
      mockSession([role]);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    }

    it.each(['ADMIN', 'SUPERVISOR'])(
      'shows a Delete button per plan to a %s',
      async (role) => {
        await signInAs(role);
        mockApi([LUBE, SEALS]);
        renderPage();

        expect(
          await screen.findByRole('button', {
            name: 'Delete Quarterly lubrication',
          }),
        ).toBeInTheDocument();
        expect(
          screen.getByRole('button', { name: 'Delete Seal inspection' }),
        ).toBeInTheDocument();
      },
    );

    it.each(['TECHNICIAN', 'VIEWER'])(
      'hides Delete from a %s',
      async (role) => {
        await signInAs(role);
        mockApi([LUBE]);
        renderPage();

        await screen.findByRole('row', { name: /Quarterly lubrication/ });
        expect(
          screen.queryByRole('button', { name: /^Delete / }),
        ).not.toBeInTheDocument();
      },
    );

    it('asks for confirmation first, and keeps the plan when declined', async () => {
      const user = userEvent.setup();
      await signInAs('ADMIN');
      const { store } = mockApi([LUBE]);
      renderPage();

      await user.click(
        await screen.findByRole('button', {
          name: 'Delete Quarterly lubrication',
        }),
      );
      await screen.findByRole('dialog', {
        name: 'Delete Quarterly lubrication?',
      });
      await user.click(screen.getByRole('button', { name: 'Keep plan' }));

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(store).toHaveLength(1);
      expect(
        screen.getByRole('row', { name: /Quarterly lubrication/ }),
      ).toBeInTheDocument();
    });

    it('blocks deletion while work orders reference the plan', async () => {
      const user = userEvent.setup();
      await signInAs('SUPERVISOR');
      const { store } = mockApi([LUBE, SEALS], { 'plan-1': 4 });
      renderPage();

      await user.click(
        await screen.findByRole('button', {
          name: 'Delete Quarterly lubrication',
        }),
      );
      const dialog = await screen.findByRole('dialog');

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        '4 work orders were raised from it',
      );
      expect(
        within(dialog).getByRole('link', { name: 'View work orders' }),
      ).toHaveAttribute('href', '/plans/plan-1');
      expect(
        within(dialog).getByRole('button', { name: 'Delete plan' }),
      ).toBeDisabled();
      expect(store).toHaveLength(2);
    });

    it('deletes a plan, refreshes the list and confirms', async () => {
      const user = userEvent.setup();
      await signInAs('ADMIN');
      mockApi([LUBE, SEALS]);
      renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Delete Seal inspection' }),
      );
      const dialog = await screen.findByRole('dialog');
      const confirm = within(dialog).getByRole('button', {
        name: 'Delete plan',
      });
      await waitFor(() => expect(confirm).toBeEnabled());
      await user.click(confirm);

      await waitFor(() =>
        expect(
          screen.queryByRole('row', { name: /Seal inspection/ }),
        ).not.toBeInTheDocument(),
      );
      expect(screen.getByRole('status')).toHaveTextContent(
        'Seal inspection deleted.',
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(
        screen.getByRole('row', { name: /Quarterly lubrication/ }),
      ).toBeInTheDocument();
    });

    it('steps back a page when the last plan on a later page is deleted', async () => {
      const user = userEvent.setup();
      await signInAs('ADMIN');
      mockApi([LUBE, SEALS, makePlan({ id: 'plan-3', name: 'Alignment' })]);
      renderPage('/app/plans?page=2');

      await user.click(
        await screen.findByRole('button', { name: 'Delete Alignment' }),
      );
      const dialog = await screen.findByRole('dialog');
      const confirm = within(dialog).getByRole('button', {
        name: 'Delete plan',
      });
      await waitFor(() => expect(confirm).toBeEnabled());
      await user.click(confirm);

      await waitFor(() =>
        expect(screen.getByTestId('location')).not.toHaveTextContent('page=2'),
      );
      expect(
        await screen.findByRole('row', { name: /Quarterly lubrication/ }),
      ).toBeInTheDocument();
    });

    it('shows the server refusal and keeps the plan when the backend returns 409', async () => {
      const user = userEvent.setup();
      await signInAs('ADMIN');
      mockApi([LUBE]);
      server.use(
        http.delete('/maintenance-plans/:id', () =>
          HttpResponse.json(
            {
              statusCode: 409,
              error: 'Conflict',
              message: 'This operation violates a related record constraint',
            },
            { status: 409 },
          ),
        ),
      );
      renderPage();

      await user.click(
        await screen.findByRole('button', {
          name: 'Delete Quarterly lubrication',
        }),
      );
      const dialog = await screen.findByRole('dialog');
      const confirm = within(dialog).getByRole('button', {
        name: 'Delete plan',
      });
      await waitFor(() => expect(confirm).toBeEnabled());
      await user.click(confirm);

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'still reference it, so it cannot be deleted',
      );
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(
        screen.getByRole('row', { name: /Quarterly lubrication/ }),
      ).toBeInTheDocument();
    });

    it('shows the confirmation after being sent back from a deleted plan page', async () => {
      await signInAs('ADMIN');
      mockApi([SEALS]);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter
            initialEntries={[
              { pathname: '/app/plans', state: { deletedPlanName: 'Gone' } },
            ]}
          >
            <PlansListPage />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      expect(await screen.findByRole('status')).toHaveTextContent(
        'Gone deleted.',
      );
    });
  });

  it('navigates to the plan detail page when a row is clicked', async () => {
    const user = userEvent.setup();
    mockSession(['VIEWER']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    server.use(
      http.get('/assets', () =>
        HttpResponse.json({
          data: [makeAsset({})],
          meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
        }),
      ),
      http.get('/maintenance-plans', () =>
        HttpResponse.json({
          data: [makePlan({ id: 'plan-99', name: 'Belt inspection' })],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    renderPage();

    const row = await screen.findByRole(
      'row',
      { name: /Belt inspection/ },
      { timeout: 5000 },
    );
    await user.click(row);

    expect(
      await screen.findByText('Plan detail route: plan-99'),
    ).toBeInTheDocument();
  });

  it('opens Edit without navigating to the plan detail page', async () => {
    const user = userEvent.setup();
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    server.use(
      http.get('/assets', () =>
        HttpResponse.json({
          data: [makeAsset({})],
          meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
        }),
      ),
      http.get('/maintenance-plans', () =>
        HttpResponse.json({
          data: [makePlan({ id: 'plan-99', name: 'Belt inspection' })],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    renderPage();

    const row = await screen.findByRole(
      'row',
      { name: /Belt inspection/ },
      { timeout: 5000 },
    );
    await user.click(within(row).getByRole('button', { name: 'Edit' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByText(/Plan detail route/)).not.toBeInTheDocument();
  });
});
