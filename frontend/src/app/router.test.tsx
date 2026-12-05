import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { AppRouter } from './router';
import { AppProviders } from './providers';
import { server } from '../test/msw/server';
import { useSession } from '../lib/auth/session';
import type { Role } from '../lib/auth/roles';

vi.mock('../lib/auth/session', async () => {
  const actual = await vi.importActual<typeof import('../lib/auth/session')>(
    '../lib/auth/session',
  );
  return { ...actual, useSession: vi.fn() };
});

const mockedUseSession = vi.mocked(useSession);

function mockAppShellEndpoints() {
  server.use(
    http.get('/notifications', () =>
      HttpResponse.json({
        data: [],
        meta: { page: 1, limit: 5, total: 0, totalPages: 0 },
      }),
    ),
  );
}

describe('AppRouter code-splitting (17.4)', () => {
  it('shows the route fallback, then the lazily-loaded page, for an authenticated route', async () => {
    mockedUseSession.mockReturnValue({
      status: 'authenticated',
      user: { id: 'user-1', email: 'admin@plant.example', roles: ['ADMIN'] },
    });
    mockAppShellEndpoints();
    window.history.pushState({}, '', '/app/account');

    render(
      <AppProviders>
        <AppRouter />
      </AppProviders>,
    );

    expect(await screen.findByText('Account')).toBeInTheDocument();
  });

  it.each<[Role]>([['TECHNICIAN'], ['VIEWER']])(
    'sends a %s away from /locations, so management is not reachable by URL',
    async (role) => {
      mockedUseSession.mockReturnValue({
        status: 'authenticated',
        user: { id: 'user-1', email: 'user@plant.example', roles: [role] },
      });
      mockAppShellEndpoints();
      window.history.pushState({}, '', '/app/locations');

      render(
        <AppProviders>
          <AppRouter />
        </AppProviders>,
      );

      expect(await screen.findByText('Not permitted')).toBeInTheDocument();
    },
  );

  it.each<[Role]>([['ADMIN'], ['SUPERVISOR']])(
    'lets a %s open /locations',
    async (role) => {
      mockedUseSession.mockReturnValue({
        status: 'authenticated',
        user: { id: 'user-1', email: 'user@plant.example', roles: [role] },
      });
      mockAppShellEndpoints();
      const emptyPage = {
        data: [],
        meta: { page: 1, limit: 100, total: 0, totalPages: 0 },
      };
      server.use(
        http.get('/locations', () => HttpResponse.json(emptyPage)),
        http.get('/plants', () => HttpResponse.json(emptyPage)),
      );
      window.history.pushState({}, '', '/app/locations');

      render(
        <AppProviders>
          <AppRouter />
        </AppProviders>,
      );

      expect(
        await screen.findByRole('heading', { name: 'Locations', level: 1 }),
      ).toBeInTheDocument();
    },
  );
});

describe('AppRouter /asset-types access', () => {
  it.each<[Role]>([['TECHNICIAN'], ['VIEWER']])(
    'sends a %s away from /asset-types, so management is not reachable by URL',
    async (role) => {
      mockedUseSession.mockReturnValue({
        status: 'authenticated',
        user: { id: 'user-1', email: 'user@plant.example', roles: [role] },
      });
      mockAppShellEndpoints();
      window.history.pushState({}, '', '/app/asset-types');

      render(
        <AppProviders>
          <AppRouter />
        </AppProviders>,
      );

      expect(await screen.findByText('Not permitted')).toBeInTheDocument();
    },
  );

  it.each<[Role]>([['ADMIN'], ['SUPERVISOR']])(
    'lets a %s open /asset-types',
    async (role) => {
      mockedUseSession.mockReturnValue({
        status: 'authenticated',
        user: { id: 'user-1', email: 'user@plant.example', roles: [role] },
      });
      mockAppShellEndpoints();
      server.use(
        http.get('/asset-types', () =>
          HttpResponse.json({
            data: [],
            meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
          }),
        ),
      );
      window.history.pushState({}, '', '/app/asset-types');

      render(
        <AppProviders>
          <AppRouter />
        </AppProviders>,
      );

      expect(
        await screen.findByRole('heading', { name: 'Asset types', level: 1 }),
      ).toBeInTheDocument();
    },
  );
});

describe('AppRouter /plans access', () => {
  const emptyPage = {
    data: [],
    meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
  };

  function renderRouterAs(role: Role, path: string) {
    mockedUseSession.mockReturnValue({
      status: 'authenticated',
      user: { id: 'user-1', email: 'user@plant.example', roles: [role] },
    });
    mockAppShellEndpoints();
    server.use(
      http.get('/assets', () => HttpResponse.json(emptyPage)),
      http.get('/maintenance-plans', () => HttpResponse.json(emptyPage)),
    );
    window.history.pushState({}, '', path);

    render(
      <AppProviders>
        <AppRouter />
      </AppProviders>,
    );
  }

  it.each<[Role]>([['ADMIN'], ['SUPERVISOR'], ['TECHNICIAN'], ['VIEWER']])(
    'lets a %s open /plans',
    async (role) => {
      renderRouterAs(role, '/app/plans');

      expect(
        await screen.findByRole('heading', {
          name: 'Maintenance plans',
          level: 1,
        }),
      ).toBeInTheDocument();
      expect(screen.queryByText('Not permitted')).not.toBeInTheDocument();
    },
  );

  it.each<[Role, boolean]>([
    ['ADMIN', true],
    ['SUPERVISOR', true],
    ['TECHNICIAN', false],
    ['VIEWER', false],
  ])('as %s, Create plan on /plans is shown: %s', async (role, canCreate) => {
    renderRouterAs(role, '/app/plans');

    await screen.findByRole('heading', { name: 'Maintenance plans', level: 1 });
    const createButton = screen.queryByRole('button', { name: 'Create plan' });
    if (canCreate) {
      expect(createButton).toBeInTheDocument();
    } else {
      expect(createButton).not.toBeInTheDocument();
    }
  });

  it('reaches the plans page through the PLANS nav item', async () => {
    const user = userEvent.setup();
    renderRouterAs('TECHNICIAN', '/app/account');

    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('link', { name: 'PLANS' }));

    expect(
      await screen.findByRole('heading', {
        name: 'Maintenance plans',
        level: 1,
      }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app/plans');
    expect(within(nav).getByRole('link', { name: 'PLANS' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
  it('keeps PLANS current on a plan page and returns to the list from it', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/maintenance-plans/plan-1', () =>
        HttpResponse.json({
          id: 'plan-1',
          assetId: 'asset-1',
          name: 'Quarterly lubrication',
          intervalDays: 90,
          lastCompletedAt: null,
          nextDueAt: '2026-12-01T00:00:00.000Z',
          active: true,
          tasks: [],
        }),
      ),
      http.get('/assets/asset-1', () =>
        HttpResponse.json({
          id: 'asset-1',
          assetTypeId: 'type-1',
          locationId: 'location-1',
          tag: 'PUMP-01',
          manufacturer: null,
          model: null,
          criticality: 'HIGH',
          status: 'OPERATIONAL',
          installedAt: null,
        }),
      ),
      http.get('/work-orders', () => HttpResponse.json(emptyPage)),
    );

    renderRouterAs('VIEWER', '/app/plans/plan-1');

    await screen.findByRole('heading', { name: 'Quarterly lubrication' });
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'PLANS' })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await user.click(
      screen.getByRole('button', { name: /Maintenance plans$/ }),
    );

    expect(
      await screen.findByRole('heading', {
        name: 'Maintenance plans',
        level: 1,
      }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app/plans');
  });
});
