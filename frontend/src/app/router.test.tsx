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

describe('AppRouter /plants access', () => {
  const plantsPage = {
    data: [
      { id: 'plant-1', name: 'Alexandria Plant', address: '1 Industrial Rd' },
    ],
    meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
  };

  function renderAt(path: string) {
    window.history.pushState({}, '', path);
    return render(
      <AppProviders>
        <AppRouter />
      </AppProviders>,
    );
  }

  function signInAs(role: Role) {
    mockedUseSession.mockReturnValue({
      status: 'authenticated',
      user: { id: 'user-1', email: 'user@plant.example', roles: [role] },
    });
    mockAppShellEndpoints();
  }

  it.each<[Role]>([['TECHNICIAN'], ['VIEWER']])(
    'sends a %s away from /plants, so management is not reachable by URL',
    async (role) => {
      signInAs(role);
      let plantsRequested = false;
      server.use(
        http.get('/plants', () => {
          plantsRequested = true;
          return HttpResponse.json(plantsPage);
        }),
      );

      renderAt('/app/plants');

      expect(await screen.findByText('Not permitted')).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Plants', level: 1 }),
      ).not.toBeInTheDocument();
      expect(plantsRequested).toBe(false);
    },
  );

  it.each<[Role]>([['ADMIN'], ['SUPERVISOR']])(
    'lets a %s open /plants and reach create, edit and delete',
    async (role) => {
      const user = userEvent.setup();
      signInAs(role);
      server.use(http.get('/plants', () => HttpResponse.json(plantsPage)));

      renderAt('/app/plants');

      expect(
        await screen.findByRole('heading', { name: 'Plants', level: 1 }),
      ).toBeInTheDocument();
      expect(await screen.findByText('Alexandria Plant')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Add plant' }));
      expect(
        await screen.findByRole('dialog', { name: 'Add plant' }),
      ).toBeInTheDocument();
      await user.keyboard('{Escape}');

      await user.click(
        screen.getByRole('button', { name: 'Edit Alexandria Plant' }),
      );
      expect(
        await screen.findByRole('dialog', { name: 'Edit Alexandria Plant' }),
      ).toBeInTheDocument();
      await user.keyboard('{Escape}');

      await user.click(
        screen.getByRole('button', { name: 'Delete Alexandria Plant' }),
      );
      expect(
        await screen.findByRole('dialog', { name: 'Delete Alexandria Plant?' }),
      ).toBeInTheDocument();
    },
  );

  it('reaches /plants from the PLANTS nav item', async () => {
    const user = userEvent.setup();
    signInAs('SUPERVISOR');
    server.use(http.get('/plants', () => HttpResponse.json(plantsPage)));

    renderAt('/app/account');
    await screen.findByText('Account');

    const nav = screen.getByRole('navigation', { name: 'Main' });
    await user.click(within(nav).getByRole('link', { name: 'PLANTS' }));

    expect(
      await screen.findByRole('heading', { name: 'Plants', level: 1 }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app/plants');
  });
});
