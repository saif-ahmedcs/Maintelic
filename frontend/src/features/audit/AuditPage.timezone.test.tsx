import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HttpResponse, http } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import AuditPage from './AuditPage';
import type { AuditLog } from './api';

vi.mock('../../lib/format/timezone', () => ({
  PLANT_TIMEZONE: 'Africa/Cairo',
}));

afterEach(async () => {
  server.use(
    http.post('/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
  await signOut();
});

function renderPage(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AuditPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function makeAuditLog(overrides: Partial<AuditLog>): AuditLog {
  return {
    id: 'audit-1',
    actorUserId: '11111111-2222-3333-4444-555555555555',
    entityType: 'Asset',
    entityId: '22222222-3333-4444-5555-666666666666',
    action: 'STATUS_CHANGE',
    before: { status: 'OPERATIONAL' },
    after: { status: 'CRITICAL' },
    source: 'manual',
    createdAt: '2026-10-20T21:30:00.000Z',
    ...overrides,
  };
}

async function requestAuditPage(initialEntry: string, entries: AuditLog[]) {
  server.use(
    http.get('/auth/me', () =>
      HttpResponse.json({
        id: 'user-1',
        email: 'admin@plant.example',
        roles: ['ADMIN'],
      }),
    ),
  );
  await signIn({ accessToken: 'token', refreshToken: 'refresh' });

  const requests: URL[] = [];
  server.use(
    http.get('/audit', ({ request }) => {
      requests.push(new URL(request.url));
      return HttpResponse.json({
        data: entries,
        meta: {
          page: 1,
          limit: 20,
          total: entries.length,
          totalPages: 1,
        },
      });
    }),
  );

  renderPage(initialEntry);
  await screen.findByRole('table');
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  return requests[0]!.searchParams;
}

describe('AuditPage date filters (plant timezone Africa/Cairo)', () => {
  it('interprets the selected dates as Cairo calendar days, not UTC days', async () => {
    const params = await requestAuditPage(
      '/app/audit?dateFrom=2026-10-21&dateTo=2026-10-21',
      [],
    );

    // Cairo is UTC+3 on 21 Oct 2026 (daylight saving ends on 29 Oct).
    expect(params.get('dateFrom')).toBe('2026-10-20T21:00:00.000Z');
    expect(params.get('dateTo')).toBe('2026-10-21T20:59:59.999999Z');
  });

  it('requests a range that contains the entry the table shows on that Cairo date', async () => {
    const params = await requestAuditPage(
      '/app/audit?dateFrom=2026-10-21&dateTo=2026-10-21',
      [makeAuditLog({ createdAt: '2026-10-20T21:30:00.000Z' })],
    );

    // Shown as 21 Oct 00:30 in the plant timezone ...
    expect(await screen.findByText('21 Oct 2026 00:30')).toBeInTheDocument();
    // ... which is before midnight UTC, so a UTC-day filter would have missed it.
    const created = Date.parse('2026-10-20T21:30:00.000Z');
    expect(created).toBeGreaterThanOrEqual(Date.parse(params.get('dateFrom')!));
    expect(created).toBeLessThanOrEqual(Date.parse(params.get('dateTo')!));
  });

  it('uses the standard-time offset in winter', async () => {
    const params = await requestAuditPage(
      '/app/audit?dateFrom=2026-01-15&dateTo=2026-01-15',
      [],
    );

    expect(params.get('dateFrom')).toBe('2026-01-14T22:00:00.000Z');
    expect(params.get('dateTo')).toBe('2026-01-15T21:59:59.999999Z');
  });

  it('keeps a daylight-saving day to its real 23-hour length', async () => {
    const params = await requestAuditPage(
      '/app/audit?dateFrom=2026-04-24&dateTo=2026-04-24',
      [],
    );

    expect(params.get('dateFrom')).toBe('2026-04-23T22:00:00.000Z');
    expect(params.get('dateTo')).toBe('2026-04-24T20:59:59.999999Z');
  });

  it('sends no date bounds when no dates are selected', async () => {
    const params = await requestAuditPage('/app/audit', []);

    expect(params.has('dateFrom')).toBe(false);
    expect(params.has('dateTo')).toBe(false);
  });
});
