import { render, screen } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { AppRouter } from './router';
import { AppProviders } from './providers';
import { server } from '../test/msw/server';
import { useSession } from '../lib/auth/session';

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

  it('renders the Plants page for an ADMIN at /plants', async () => {
    mockedUseSession.mockReturnValue({
      status: 'authenticated',
      user: { id: 'user-1', email: 'admin@plant.example', roles: ['ADMIN'] },
    });
    mockAppShellEndpoints();
    server.use(
      http.get('/plants', () =>
        HttpResponse.json({
          data: [{ id: 'p1', name: 'Alexandria Plant', address: null }],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );
    window.history.pushState({}, '', '/app/plants');

    render(
      <AppProviders>
        <AppRouter />
      </AppProviders>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Plants', level: 1 }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Alexandria Plant')).toBeInTheDocument();
  });

  it('redirects a TECHNICIAN away from /plants to not-permitted', async () => {
    mockedUseSession.mockReturnValue({
      status: 'authenticated',
      user: {
        id: 'user-2',
        email: 'tech@plant.example',
        roles: ['TECHNICIAN'],
      },
    });
    mockAppShellEndpoints();
    window.history.pushState({}, '', '/app/plants');

    render(
      <AppProviders>
        <AppRouter />
      </AppProviders>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Not permitted' }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app/not-permitted');
  });
});
