import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import WorkOrderDetailPage from './WorkOrderDetailPage';
import type { Asset } from '../assets/api';
import type { WorkOrder } from './api';
import type { SparePart } from '../spare-parts/api';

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

function renderPage(initialEntries: string[] = ['/app/work-orders/wo-1']) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={initialEntries}>
        <Routes>
          <Route
            path="/app/work-orders/:id"
            element={<WorkOrderDetailPage />}
          />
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

export function makeWorkOrder(overrides: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 'wo-1',
    assetId: 'asset-1',
    maintenancePlanId: null,
    status: 'OPEN',
    source: 'MANUAL',
    priority: 'HIGH',
    assignedToUserId: null,
    description: 'Replace worn seal',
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

function mockWorkOrderEndpoints(workOrder: WorkOrder) {
  server.use(
    http.get(`/work-orders/${workOrder.id}`, () =>
      HttpResponse.json(workOrder),
    ),
    http.get(`/assets/${workOrder.assetId}`, () =>
      HttpResponse.json(makeAsset({ id: workOrder.assetId })),
    ),
  );
}

describe('WorkOrderDetailPage', () => {
  it('has no axe violations when loaded (17.1)', async () => {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(makeWorkOrder({}));

    const { container } = renderPage();
    await screen.findByText('Replace worn seal');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations on the cancel-confirm dialog (17.1, Batch 3)', async () => {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(makeWorkOrder({ status: 'OPEN' }));

    const user = userEvent.setup();
    const { container } = renderPage();
    await screen.findByText('Replace worn seal');

    await user.click(screen.getByRole('button', { name: 'Cancel work order' }));
    await screen.findByRole('dialog');

    expect(await axe(container)).toHaveNoViolations();
  });

  describe('Block work order (Phase 12.1)', () => {
    it('offers a Block work order action only while IN_PROGRESS', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(makeWorkOrder({ status: 'IN_PROGRESS' }));

      renderPage();
      await screen.findByText('Replace worn seal');

      expect(
        screen.getByRole('button', { name: 'Block work order' }),
      ).toBeInTheDocument();
    });

    it('does not offer Block work order for a status other than IN_PROGRESS', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(makeWorkOrder({ status: 'ASSIGNED' }));

      renderPage();
      await screen.findByText('Replace worn seal');

      expect(
        screen.queryByRole('button', { name: 'Block work order' }),
      ).not.toBeInTheDocument();
    });

    it('requires a reason of at least 3 characters before submitting', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(makeWorkOrder({ status: 'IN_PROGRESS' }));

      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Replace worn seal');

      await user.click(
        screen.getByRole('button', { name: 'Block work order' }),
      );
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Reason'), 'ab');
      await user.click(
        within(dialog).getByRole('button', { name: 'Block work order' }),
      );

      expect(
        await within(dialog).findByText('Reason must be at least 3 characters'),
      ).toBeInTheDocument();
      // The dialog stays open and no request is sent for an invalid reason.
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('blocks the work order with the given reason and closes the dialog', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      const workOrder = makeWorkOrder({ status: 'IN_PROGRESS' });
      mockWorkOrderEndpoints(workOrder);

      // The GET handler reflects whatever the PATCH handler last set, so the
      // refetch triggered after a successful block shows the new status.
      let currentWorkOrder = workOrder;
      let receivedBody: unknown;
      server.use(
        http.get(`/work-orders/${workOrder.id}`, () =>
          HttpResponse.json(currentWorkOrder),
        ),
        http.patch(
          `/work-orders/${workOrder.id}/block`,
          async ({ request }) => {
            receivedBody = await request.json();
            currentWorkOrder = {
              ...currentWorkOrder,
              status: 'BLOCKED',
              blockReason: 'Waiting on a replacement part',
            };
            return HttpResponse.json(currentWorkOrder);
          },
        ),
      );

      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Replace worn seal');

      await user.click(
        screen.getByRole('button', { name: 'Block work order' }),
      );
      const dialog = await screen.findByRole('dialog');
      await user.type(
        within(dialog).getByLabelText('Reason'),
        'Waiting on a replacement part',
      );
      await user.click(
        within(dialog).getByRole('button', { name: 'Block work order' }),
      );

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(receivedBody).toEqual({ reason: 'Waiting on a replacement part' });
      expect(await screen.findByText('BLOCKED')).toBeInTheDocument();
    });

    it('shows the saved block reason while BLOCKED', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(
        makeWorkOrder({
          status: 'BLOCKED',
          blockReason: 'Waiting on a replacement part',
        }),
      );

      renderPage();
      await screen.findByText('Replace worn seal');

      expect(screen.getByText('Blocked reason')).toBeInTheDocument();
      expect(
        screen.getByText('Waiting on a replacement part'),
      ).toBeInTheDocument();
    });

    it('shows no block reason section when BLOCKED without a saved reason', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(
        makeWorkOrder({ status: 'BLOCKED', blockReason: '   ' }),
      );

      renderPage();
      await screen.findByText('Replace worn seal');

      expect(screen.queryByText('Blocked reason')).not.toBeInTheDocument();
    });

    it('does not show a block reason when the work order is not BLOCKED', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(
        makeWorkOrder({
          status: 'IN_PROGRESS',
          blockReason: 'Stale reason',
        }),
      );

      renderPage();
      await screen.findByText('Replace worn seal');

      expect(screen.queryByText('Blocked reason')).not.toBeInTheDocument();
      expect(screen.queryByText('Stale reason')).not.toBeInTheDocument();
    });

    it('shows the server error and closes the dialog on a conflicting transition', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      const workOrder = makeWorkOrder({ status: 'IN_PROGRESS' });
      mockWorkOrderEndpoints(workOrder);

      server.use(
        http.patch(`/work-orders/${workOrder.id}/block`, () =>
          HttpResponse.json(
            {
              message: 'Cannot transition work order from BLOCKED to BLOCKED',
              path: `/work-orders/${workOrder.id}/block`,
            },
            { status: 409 },
          ),
        ),
      );

      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Replace worn seal');

      await user.click(
        screen.getByRole('button', { name: 'Block work order' }),
      );
      const dialog = await screen.findByRole('dialog');
      await user.type(
        within(dialog).getByLabelText('Reason'),
        'Waiting on a replacement part',
      );
      await user.click(
        within(dialog).getByRole('button', { name: 'Block work order' }),
      );

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(
        await screen.findByText(
          'Cannot transition work order from BLOCKED to BLOCKED',
        ),
      ).toBeInTheDocument();
    });

    it('has no axe violations on the block-reason dialog (17.1)', async () => {
      mockSession(['SUPERVISOR']);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(makeWorkOrder({ status: 'IN_PROGRESS' }));

      const user = userEvent.setup();
      const { container } = renderPage();
      await screen.findByText('Replace worn seal');

      await user.click(
        screen.getByRole('button', { name: 'Block work order' }),
      );
      await screen.findByRole('dialog');

      expect(await axe(container)).toHaveNoViolations();
    });
  });
});

function makePart(overrides: Partial<SparePart> = {}): SparePart {
  return {
    id: 'part-1',
    sku: 'BRG-6205',
    name: 'Bearing 6205',
    quantityOnHand: 5,
    reorderThreshold: 2,
    unitCost: 12.5,
    isLowStock: false,
    isOutOfStock: false,
    ...overrides,
  };
}

function mockSparePartsList(parts: SparePart[]) {
  server.use(
    http.get('/spare-parts', () =>
      HttpResponse.json({
        data: parts,
        meta: { page: 1, limit: 100, total: parts.length, totalPages: 1 },
      }),
    ),
  );
}

describe('Complete work order with parts (BL-02)', () => {
  async function openCompleteDialog(workOrder: WorkOrder) {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(workOrder);
    const user = userEvent.setup();
    const view = renderPage();
    await screen.findByText('Replace worn seal');
    await user.click(screen.getByRole('button', { name: 'Complete' }));
    const dialog = await screen.findByRole('dialog');
    return { user, dialog, ...view };
  }

  it('opens a parts dialog instead of completing immediately', async () => {
    mockSparePartsList([makePart()]);
    let called = false;
    server.use(
      http.patch('/work-orders/wo-1/complete', () => {
        called = true;
        return HttpResponse.json(makeWorkOrder());
      }),
    );
    const { dialog } = await openCompleteDialog(
      makeWorkOrder({ status: 'IN_PROGRESS' }),
    );
    expect(
      within(dialog).getByRole('button', { name: 'Add part' }),
    ).toBeInTheDocument();
    expect(called).toBe(false);
  });

  it('sends the selected parts and quantities', async () => {
    mockSparePartsList([makePart()]);
    let body: unknown;
    server.use(
      http.patch('/work-orders/wo-1/complete', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          makeWorkOrder({
            status: 'COMPLETED',
            totalCost: 25,
            parts: [
              {
                sparePartId: 'part-1',
                quantityUsed: 2,
                unitCostAtCompletion: 12.5,
              },
            ],
          }),
        );
      }),
    );
    const { user, dialog } = await openCompleteDialog(
      makeWorkOrder({ status: 'IN_PROGRESS' }),
    );

    await user.click(within(dialog).getByRole('button', { name: 'Add part' }));
    await user.click(within(dialog).getByLabelText('Part 1'));
    await user.click(
      await within(dialog).findByRole('option', { name: /BRG-6205/ }),
    );
    const qty = within(dialog).getByLabelText('Quantity used 1');
    await user.clear(qty);
    await user.type(qty, '2');
    await user.click(
      within(dialog).getByRole('button', { name: 'Complete work order' }),
    );

    await waitFor(() =>
      expect(body).toEqual({
        parts: [{ sparePartId: 'part-1', quantityUsed: 2 }],
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
  });

  it('completes with no parts when none are added', async () => {
    mockSparePartsList([makePart()]);
    let body: unknown;
    server.use(
      http.patch('/work-orders/wo-1/complete', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(makeWorkOrder({ status: 'COMPLETED' }));
      }),
    );
    const { user, dialog } = await openCompleteDialog(
      makeWorkOrder({ status: 'IN_PROGRESS' }),
    );
    await user.click(
      within(dialog).getByRole('button', { name: 'Complete work order' }),
    );
    await waitFor(() => expect(body).toEqual({}));
  });

  it('validates part and quantity before sending', async () => {
    mockSparePartsList([makePart()]);
    const { user, dialog } = await openCompleteDialog(
      makeWorkOrder({ status: 'IN_PROGRESS' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add part' }));
    await user.click(
      within(dialog).getByRole('button', { name: 'Complete work order' }),
    );
    expect(
      await within(dialog).findByText('Select a part'),
    ).toBeInTheDocument();
  });

  it('shows the backend insufficient-stock message and keeps the dialog open', async () => {
    mockSparePartsList([makePart()]);
    const message =
      'Insufficient stock for spare part BRG-6205: requested 9, available 5';
    server.use(
      http.patch('/work-orders/wo-1/complete', () =>
        HttpResponse.json({ message }, { status: 409 }),
      ),
    );
    const { user, dialog } = await openCompleteDialog(
      makeWorkOrder({ status: 'IN_PROGRESS' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Add part' }));
    await user.click(within(dialog).getByLabelText('Part 1'));
    await user.click(
      await within(dialog).findByRole('option', { name: /BRG-6205/ }),
    );
    const qty = within(dialog).getByLabelText('Quantity used 1');
    await user.clear(qty);
    await user.type(qty, '9');
    await user.click(
      within(dialog).getByRole('button', { name: 'Complete work order' }),
    );

    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows total cost for a completed work order', async () => {
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(
      makeWorkOrder({
        status: 'COMPLETED',
        totalCost: 25,
        parts: [
          {
            sparePartId: 'part-1',
            quantityUsed: 2,
            unitCostAtCompletion: 12.5,
          },
        ],
      }),
    );
    server.use(
      http.get('/spare-parts/part-1', () => HttpResponse.json(makePart())),
    );
    renderPage();
    expect(await screen.findByText('Total cost: 25.00')).toBeInTheDocument();
  });
});

describe('Work order assignee', () => {
  function mockSessionAs(roles: string[], name?: string | null) {
    server.use(
      http.get('/auth/me', () =>
        HttpResponse.json({
          id: 'user-1',
          email: 'me@plant.example',
          roles,
          ...(name === undefined ? {} : { name }),
        }),
      ),
    );
  }

  // GET /users is ADMIN-only; the page must use the assignee lookup instead.
  let adminUsersApiCalls = 0;
  beforeEach(() => {
    adminUsersApiCalls = 0;
    server.use(
      http.get('/users', () => {
        adminUsersApiCalls += 1;
        return HttpResponse.json({ message: 'Forbidden' }, { status: 403 });
      }),
    );
  });

  function mockUsers(
    users: { id: string; name: string | null }[],
    onRequest?: (url: URL) => void,
  ) {
    server.use(
      http.get('/work-orders/assignees', ({ request }) => {
        const url = new URL(request.url);
        onRequest?.(url);
        const page = Number(url.searchParams.get('page') ?? '1');
        const limit = Number(url.searchParams.get('limit') ?? '20');
        const slice = users.slice((page - 1) * limit, page * limit);
        return HttpResponse.json({
          data: slice.map((user) => ({
            ...user,
            email: `${user.id}@plant.example`,
          })),
          meta: {
            page,
            limit,
            total: users.length,
            totalPages: Math.max(1, Math.ceil(users.length / limit)),
          },
        });
      }),
    );
  }

  async function loadPage(
    roles: string[],
    workOrder: WorkOrder,
    name?: string | null,
  ) {
    mockSessionAs(roles, name);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(workOrder);
    renderPage();
    await screen.findByText('Replace worn seal');
  }

  it('shows "Unassigned" and makes no user request when nobody is assigned', async () => {
    let usersRequested = false;
    mockUsers([], () => {
      usersRequested = true;
    });
    await loadPage(['ADMIN'], makeWorkOrder({ assignedToUserId: null }));

    expect(screen.getByText('Assignee:')).toBeInTheDocument();
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
    expect(usersRequested).toBe(false);
  });

  it('shows the signed-in user’s own name from the session without a user request', async () => {
    let usersRequested = false;
    mockUsers([], () => {
      usersRequested = true;
    });
    await loadPage(
      ['ADMIN'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-1' }),
      'Alice Admin',
    );

    expect(screen.getByText('Alice Admin')).toBeInTheDocument();
    expect(usersRequested).toBe(false);
  });

  it('falls back to "You" when the signed-in assignee has no name', async () => {
    await loadPage(
      ['TECHNICIAN'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-1' }),
      null,
    );

    expect(screen.getByText('You')).toBeInTheDocument();
  });

  it.each(['ADMIN', 'SUPERVISOR'])(
    'lets a %s see another user’s name via the assignee lookup, requested once (P2-3)',
    async (role) => {
      const requests: URL[] = [];
      mockUsers(
        [
          { id: 'user-1', name: 'Alice Admin' },
          { id: 'user-2', name: 'Tom Technician' },
        ],
        (url) => requests.push(url),
      );
      await loadPage(
        [role],
        makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
      );

      expect(await screen.findByText('Tom Technician')).toBeInTheDocument();
      expect(requests).toHaveLength(1);
      expect(adminUsersApiCalls).toBe(0);
      expect(
        screen.queryByText('user-2@plant.example'),
      ).not.toBeInTheDocument();
    },
  );

  it('finds the assignee on a later page of the assignee lookup', async () => {
    const users = Array.from({ length: 120 }, (_, i) => ({
      id: `u-${i}`,
      name: `User ${i}`,
    }));
    const pages: string[] = [];
    mockUsers(users, (url) => pages.push(url.searchParams.get('page') ?? ''));
    await loadPage(
      ['ADMIN'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'u-110' }),
    );

    expect(await screen.findByText('User 110')).toBeInTheDocument();
    expect(pages).toEqual(['1', '2']);
  });

  it('shows "Unnamed user" for an assignee with no name', async () => {
    mockUsers([{ id: 'user-2', name: null }]);
    await loadPage(
      ['ADMIN'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
    );

    expect(await screen.findByText('Unnamed user')).toBeInTheDocument();
  });

  it('shows "Name unavailable" when an ADMIN’s lookup does not contain the assignee', async () => {
    mockUsers([{ id: 'user-9', name: 'Someone Else' }]);
    await loadPage(
      ['ADMIN'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
    );

    expect(await screen.findByText('Name unavailable')).toBeInTheDocument();
  });

  it('shows "Name unavailable" when the assignee lookup fails to load', async () => {
    server.use(
      http.get('/work-orders/assignees', () =>
        HttpResponse.json({}, { status: 500 }),
      ),
    );
    await loadPage(
      ['SUPERVISOR'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
    );

    expect(await screen.findByText('Name unavailable')).toBeInTheDocument();
  });

  it.each(['TECHNICIAN', 'VIEWER'])(
    'makes no lookup request for a %s and shows a fallback (not authorised to see names)',
    async (role) => {
      let lookupRequested = false;
      mockUsers([{ id: 'user-2', name: 'Tom Technician' }], () => {
        lookupRequested = true;
      });
      await loadPage(
        [role],
        makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
      );

      expect(screen.getByText('Name unavailable')).toBeInTheDocument();
      expect(screen.queryByText('Tom Technician')).not.toBeInTheDocument();
      expect(lookupRequested).toBe(false);
      expect(adminUsersApiCalls).toBe(0);
    },
  );

  it('has no axe violations with an assignee shown (17.1)', async () => {
    mockUsers([{ id: 'user-2', name: 'Tom Technician' }]);
    mockSessionAs(['ADMIN']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
    );
    const { container } = renderPage();
    await screen.findByText('Tom Technician');

    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Work order action permissions', () => {
  const ME = 'user-1';

  async function loadAs(roles: string[], workOrder: WorkOrder) {
    // mockSession signs in as id "user-1".
    mockSession(roles);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(workOrder);
    // ADMIN/SUPERVISOR look up other assignees' names; names are not under
    // test here, so answer with an empty directory.
    server.use(
      http.get('/work-orders/assignees', () =>
        HttpResponse.json({
          data: [],
          meta: { page: 1, limit: 100, total: 0, totalPages: 1 },
        }),
      ),
    );
    renderPage();
    await screen.findByText('Replace worn seal');
  }

  function actionNames(): string[] {
    const names = [
      'Assign to me',
      'Start work',
      'Complete',
      'Block work order',
      'Cancel work order',
    ];
    return names.filter(
      (name) => screen.queryByRole('button', { name }) !== null,
    );
  }

  it('offers the assigned TECHNICIAN Start work but not Cancel', async () => {
    await loadAs(
      ['TECHNICIAN'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: ME }),
    );
    expect(actionNames()).toEqual(['Start work']);
  });

  it('offers a TECHNICIAN no action on a work order assigned to someone else', async () => {
    await loadAs(
      ['TECHNICIAN'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'someone-else' }),
    );
    expect(actionNames()).toEqual([]);
  });

  it('offers the assigned TECHNICIAN Complete and Block while IN_PROGRESS', async () => {
    await loadAs(
      ['TECHNICIAN'],
      makeWorkOrder({ status: 'IN_PROGRESS', assignedToUserId: ME }),
    );
    expect(actionNames()).toEqual(['Complete', 'Block work order']);
  });

  it('offers a non-assignee TECHNICIAN nothing while IN_PROGRESS', async () => {
    await loadAs(
      ['TECHNICIAN'],
      makeWorkOrder({
        status: 'IN_PROGRESS',
        assignedToUserId: 'someone-else',
      }),
    );
    expect(actionNames()).toEqual([]);
  });

  it('offers a TECHNICIAN nothing on an unassigned IN_PROGRESS work order', async () => {
    await loadAs(
      ['TECHNICIAN'],
      makeWorkOrder({ status: 'IN_PROGRESS', assignedToUserId: null }),
    );
    expect(actionNames()).toEqual([]);
  });

  it('offers a SUPERVISOR every action on an unassigned IN_PROGRESS work order', async () => {
    await loadAs(
      ['SUPERVISOR'],
      makeWorkOrder({ status: 'IN_PROGRESS', assignedToUserId: null }),
    );
    expect(actionNames()).toEqual([
      'Complete',
      'Block work order',
      'Cancel work order',
    ]);
  });

  it('offers a SUPERVISOR Start work and Cancel on an order assigned to someone else', async () => {
    await loadAs(
      ['SUPERVISOR'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'someone-else' }),
    );
    expect(actionNames()).toEqual(['Start work', 'Cancel work order']);
  });

  it('offers an ADMIN Start work on an unassigned BLOCKED work order', async () => {
    await loadAs(
      ['ADMIN'],
      makeWorkOrder({
        status: 'BLOCKED',
        assignedToUserId: null,
        blockReason: 'Waiting on part',
      }),
    );
    expect(actionNames()).toEqual(['Start work', 'Cancel work order']);
  });

  it('offers a non-assignee TECHNICIAN nothing on a BLOCKED work order', async () => {
    await loadAs(
      ['TECHNICIAN'],
      makeWorkOrder({
        status: 'BLOCKED',
        assignedToUserId: 'someone-else',
        blockReason: 'Waiting on part',
      }),
    );
    expect(actionNames()).toEqual([]);
  });

  it('offers a TECHNICIAN Assign to me on an unassigned OPEN work order', async () => {
    await loadAs(['TECHNICIAN'], makeWorkOrder({ status: 'OPEN' }));
    expect(actionNames()).toEqual(['Assign to me']);
  });

  it('offers a TECHNICIAN no Assign to me on an OPEN work order held by someone else', async () => {
    await loadAs(
      ['TECHNICIAN'],
      makeWorkOrder({ status: 'OPEN', assignedToUserId: 'someone-else' }),
    );
    expect(actionNames()).toEqual([]);
  });

  it('offers a VIEWER no action even as the assignee', async () => {
    await loadAs(
      ['VIEWER'],
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: ME }),
    );
    expect(actionNames()).toEqual([]);
  });

  it('still shows the backend’s rejection if an offered action is refused', async () => {
    mockSession(['TECHNICIAN']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: ME }),
    );
    server.use(
      http.patch('/work-orders/wo-1/start', () =>
        HttpResponse.json(
          {
            message:
              'Only the assigned technician, a supervisor, or an admin can start this work order',
            path: '/work-orders/wo-1/start',
          },
          { status: 403 },
        ),
      ),
    );

    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Replace worn seal');
    await user.click(screen.getByRole('button', { name: 'Start work' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});

describe('Work order assign / reassign', () => {
  const PICKER_BUTTONS = ['Assign to user', 'Reassign'];

  const DIRECTORY = [
    { id: 'user-1', name: 'Alice Admin' },
    { id: 'user-2', name: 'Tom Technician' },
    { id: 'user-3', name: 'Tina Technician' },
  ];

  // GET /users is ADMIN-only; the picker must use the assignee lookup instead.
  let adminUsersApiCalls = 0;
  beforeEach(() => {
    adminUsersApiCalls = 0;
    server.use(
      http.get('/users', () => {
        adminUsersApiCalls += 1;
        return HttpResponse.json({ message: 'Forbidden' }, { status: 403 });
      }),
    );
  });

  function mockUsers(onRequest?: () => void) {
    server.use(
      http.get('/work-orders/assignees', () => {
        onRequest?.();
        return HttpResponse.json({
          data: DIRECTORY.map((user) => ({
            ...user,
            email: `${user.id}@plant.example`,
          })),
          meta: {
            page: 1,
            limit: 100,
            total: DIRECTORY.length,
            totalPages: 1,
          },
        });
      }),
    );
  }

  let lookupRequests = 0;

  async function loadAs(roles: string[], workOrder: WorkOrder) {
    lookupRequests = 0;
    mockSession(roles);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(workOrder);
    mockUsers(() => {
      lookupRequests += 1;
    });
    renderPage();
    await screen.findByText('Replace worn seal');
  }

  function pickerButtons() {
    return PICKER_BUTTONS.filter(
      (name) => screen.queryByRole('button', { name }) !== null,
    );
  }

  describe.each(['ADMIN', 'SUPERVISOR'])('as a %s', (role) => {
    it.each([
      ['OPEN', null, 'Assign to user'],
      ['ASSIGNED', 'user-2', 'Reassign'],
      ['IN_PROGRESS', 'user-2', 'Reassign'],
      ['BLOCKED', 'user-2', 'Reassign'],
      ['IN_PROGRESS', null, 'Assign to user'],
    ] as const)(
      'offers the picker on a %s work order assigned to %s',
      async (status, assignee, label) => {
        await loadAs(
          [role],
          makeWorkOrder({
            status,
            assignedToUserId: assignee,
            blockReason: status === 'BLOCKED' ? 'Waiting on part' : null,
          }),
        );
        expect(pickerButtons()).toEqual([label]);
      },
    );

    it.each(['COMPLETED', 'CANCELLED'] as const)(
      'offers no picker on a %s work order',
      async (status) => {
        await loadAs(
          [role],
          makeWorkOrder({ status, assignedToUserId: 'user-2' }),
        );
        expect(pickerButtons()).toEqual([]);
      },
    );
  });

  it('keeps Assign to me alongside the picker on an OPEN work order', async () => {
    await loadAs(['ADMIN'], makeWorkOrder({ status: 'OPEN' }));
    expect(
      screen.getByRole('button', { name: 'Assign to me' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Assign to user' }),
    ).toBeInTheDocument();
  });

  it.each(['TECHNICIAN', 'VIEWER'])(
    'offers a %s no picker and requests no user lookup',
    async (role) => {
      await loadAs(
        [role],
        makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-1' }),
      );
      expect(pickerButtons()).toEqual([]);
      expect(lookupRequests).toBe(0);
      expect(adminUsersApiCalls).toBe(0);
    },
  );

  it.each(['ADMIN', 'SUPERVISOR'])(
    'lets a %s reassign to the chosen user and shows the new assignee',
    async (role) => {
      mockSession([role]);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockUsers();

      let current = makeWorkOrder({
        status: 'IN_PROGRESS',
        assignedToUserId: 'user-2',
      });
      let patchBody: unknown;
      server.use(
        http.get('/work-orders/wo-1', () => HttpResponse.json(current)),
        http.get('/assets/asset-1', () => HttpResponse.json(makeAsset())),
        http.patch('/work-orders/wo-1/assign', async ({ request }) => {
          patchBody = await request.json();
          current = {
            ...current,
            assignedToUserId: (patchBody as { assignedToUserId: string })
              .assignedToUserId,
          };
          return HttpResponse.json(current);
        }),
      );

      const user = userEvent.setup();
      renderPage();
      expect(await screen.findByText('Tom Technician')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Reassign' }));
      const combobox = await screen.findByRole('combobox');
      await waitFor(() => expect(combobox).toBeEnabled());
      await user.click(combobox);
      await user.click(
        await screen.findByRole('option', { name: 'Tina Technician' }),
      );
      await user.click(screen.getByRole('button', { name: 'Save assignee' }));

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(patchBody).toEqual({ assignedToUserId: 'user-3' });
      expect(await screen.findByText('Tina Technician')).toBeInTheDocument();
      expect(screen.queryByText('Tom Technician')).not.toBeInTheDocument();
      // Status is untouched by a reassignment.
      expect(
        screen.getByRole('button', { name: 'Complete' }),
      ).toBeInTheDocument();
      // The picker never needed the ADMIN-only user list.
      expect(adminUsersApiCalls).toBe(0);
    },
  );

  it.each(['ADMIN', 'SUPERVISOR'])(
    'shares one lookup request between the assignee name and the picker for a %s',
    async (role) => {
      mockSession([role]);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });
      mockWorkOrderEndpoints(
        makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
      );
      let usersRequests = 0;
      mockUsers(() => {
        usersRequests += 1;
      });

      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Tom Technician');

      await user.click(screen.getByRole('button', { name: 'Reassign' }));
      const combobox = await screen.findByRole('combobox');
      await waitFor(() => expect(combobox).toBeEnabled());

      expect(usersRequests).toBe(1);
      expect(adminUsersApiCalls).toBe(0);
    },
  );

  it('still lets a TECHNICIAN assign themselves, sending no assignee id', async () => {
    mockSession(['TECHNICIAN']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(makeWorkOrder({ status: 'OPEN' }));
    let patchBody: unknown;
    server.use(
      http.patch('/work-orders/wo-1/assign', async ({ request }) => {
        patchBody = await request.json();
        return HttpResponse.json(
          makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-1' }),
        );
      }),
    );

    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Replace worn seal');
    await user.click(screen.getByRole('button', { name: 'Assign to me' }));

    await waitFor(() => expect(patchBody).toEqual({}));
  });

  it('has no axe violations with the assign dialog open (17.1)', async () => {
    mockSession(['ADMIN']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });
    mockWorkOrderEndpoints(
      makeWorkOrder({ status: 'ASSIGNED', assignedToUserId: 'user-2' }),
    );
    mockUsers();
    const { container } = renderPage();
    await screen.findByText('Replace worn seal');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog');
    expect(container).toContainElement(dialog);

    expect(await axe(container)).toHaveNoViolations();
  });
});
