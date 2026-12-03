import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import { AssignWorkOrderDialog } from './AssignWorkOrderDialog';

interface TestUser {
  id: string;
  name: string | null;
  email?: string;
}

// What GET /work-orders/assignees returns: the backend has already dropped
// deactivated users and users without an assignee role (e.g. VIEWER-only).
const USERS: TestUser[] = [
  { id: 'u-admin', name: 'Alice Admin' },
  { id: 'u-tech', name: 'Tom Technician' },
  { id: 'u-sup', name: 'Sue Supervisor' },
  { id: 'u-nameless', name: null, email: 'nameless@plant.example' },
];

// GET /users is ADMIN-only; the picker must never depend on it.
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

function mockUsers(users: TestUser[] = USERS) {
  server.use(
    http.get('/work-orders/assignees', () =>
      HttpResponse.json({
        data: users.map((user) => ({
          email: `${user.id}@plant.example`,
          ...user,
        })),
        meta: {
          page: 1,
          limit: 100,
          total: users.length,
          totalPages: 1,
        },
      }),
    ),
  );
}

function renderDialog(
  props: Partial<React.ComponentProps<typeof AssignWorkOrderDialog>> = {},
) {
  const onClose = vi.fn();
  const onAssigned = vi.fn();
  const onConflict = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AssignWorkOrderDialog
        open
        workOrderId="wo-1"
        currentAssigneeId={null}
        onClose={onClose}
        onAssigned={onAssigned}
        onConflict={onConflict}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { ...view, onClose, onAssigned, onConflict };
}

async function openOptions() {
  const user = userEvent.setup();
  const combobox = await screen.findByRole('combobox');
  await waitFor(() => expect(combobox).toBeEnabled());
  await user.click(combobox);
  return user;
}

describe('AssignWorkOrderDialog', () => {
  it('has no axe violations when open (17.1)', async () => {
    mockUsers();
    const { container } = renderDialog();
    await openOptions();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('titles the dialog for assigning or reassigning', async () => {
    mockUsers();
    const first = renderDialog();
    expect(
      await screen.findByRole('heading', { name: 'Assign work order' }),
    ).toBeInTheDocument();
    first.unmount();

    renderDialog({ currentAssigneeId: 'u-tech' });
    expect(
      await screen.findByRole('heading', { name: 'Reassign work order' }),
    ).toBeInTheDocument();
  });

  it('shows a disabled loading picker while users load', async () => {
    server.use(http.get('/work-orders/assignees', () => new Promise(() => {})));
    renderDialog();

    const combobox = await screen.findByRole('combobox');
    expect(combobox).toBeDisabled();
    expect(combobox).toHaveAttribute('placeholder', 'Loading users…');
  });

  it('offers the users the assignee lookup returns, sorted, labelled by name or email, without touching the ADMIN-only users API', async () => {
    mockUsers();
    renderDialog();
    await openOptions();

    const labels = (await screen.findAllByRole('option')).map(
      (option) => option.textContent,
    );
    expect(labels).toEqual([
      'Alice Admin',
      // No name: falls back to email, as elsewhere in the app.
      'nameless@plant.example',
      'Sue Supervisor',
      'Tom Technician',
    ]);
    expect(adminUsersApiCalls).toBe(0);
  });

  it('requests the lookup sorted ascending, page by page', async () => {
    const seen: string[] = [];
    server.use(
      http.get('/work-orders/assignees', ({ request }) => {
        const url = new URL(request.url);
        seen.push(
          `${url.searchParams.get('page')}:${url.searchParams.get('sortDir')}`,
        );
        const page = Number(url.searchParams.get('page'));
        return HttpResponse.json({
          data: [
            { id: `u-${page}`, name: `User ${page}`, email: `u${page}@x` },
          ],
          meta: { page, limit: 100, total: 2, totalPages: 2 },
        });
      }),
    );
    renderDialog();
    await openOptions();

    expect(
      (await screen.findAllByRole('option')).map((o) => o.textContent),
    ).toEqual(['User 1', 'User 2']);
    expect(seen).toEqual(['1:ASC', '2:ASC']);
  });

  it('does not keep roles or account state the server might send', async () => {
    server.use(
      http.get('/work-orders/assignees', () =>
        HttpResponse.json({
          data: [
            {
              id: 'u-tech',
              name: 'Tom Technician',
              email: 'tom@plant.example',
              roles: ['TECHNICIAN'],
              isActive: true,
              passwordHash: 'should-never-be-here',
            },
          ],
          meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
        }),
      ),
    );
    const { listUserDirectory } = await import('../users/api');

    expect(await listUserDirectory()).toEqual([
      { id: 'u-tech', name: 'Tom Technician', email: 'tom@plant.example' },
    ]);
  });

  it('marks the current assignee', async () => {
    mockUsers();
    renderDialog({ currentAssigneeId: 'u-tech' });
    await openOptions();

    expect(
      await screen.findByRole('option', { name: 'Tom Technician (current)' }),
    ).toBeInTheDocument();
  });

  it('says so when the lookup returns no assignable user', async () => {
    mockUsers([]);
    renderDialog();

    expect(
      await screen.findByText(
        'No active admin, supervisor or technician accounts found.',
      ),
    ).toBeInTheDocument();
  });

  it('requires a selection and sends nothing without one', async () => {
    mockUsers();
    let requested = false;
    server.use(
      http.patch('/work-orders/wo-1/assign', () => {
        requested = true;
        return HttpResponse.json({});
      }),
    );
    const { onAssigned } = renderDialog();
    const combobox = await screen.findByRole('combobox');
    await waitFor(() => expect(combobox).toBeEnabled());

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Save assignee' }));

    expect(await screen.findByText('Select a user')).toBeInTheDocument();
    expect(requested).toBe(false);
    expect(onAssigned).not.toHaveBeenCalled();
  });

  it('assigns the chosen user, then reports and closes', async () => {
    mockUsers();
    let body: unknown;
    server.use(
      http.patch('/work-orders/wo-1/assign', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(assignedWorkOrder('u-tech'));
      }),
    );
    const { onAssigned, onClose } = renderDialog();

    const user = await openOptions();
    await user.click(
      await screen.findByRole('option', { name: 'Tom Technician' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save assignee' }));

    await waitFor(() => expect(onAssigned).toHaveBeenCalledTimes(1));
    expect(body).toEqual({ assignedToUserId: 'u-tech' });
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the backend’s message and refreshes the work order on 409', async () => {
    mockUsers();
    server.use(
      http.patch('/work-orders/wo-1/assign', () =>
        HttpResponse.json(
          {
            message:
              'User u-tech is deactivated and cannot be assigned work orders',
            path: '/work-orders/wo-1/assign',
          },
          { status: 409 },
        ),
      ),
    );
    const { onAssigned, onClose, onConflict } = renderDialog();

    const user = await openOptions();
    await user.click(
      await screen.findByRole('option', { name: 'Tom Technician' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save assignee' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'User u-tech is deactivated and cannot be assigned work orders',
    );
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(onAssigned).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a permission message when the backend refuses (403)', async () => {
    mockUsers();
    server.use(
      http.patch('/work-orders/wo-1/assign', () =>
        HttpResponse.json({ message: 'Forbidden' }, { status: 403 }),
      ),
    );
    renderDialog();

    const user = await openOptions();
    await user.click(
      await screen.findByRole('option', { name: 'Tom Technician' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save assignee' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission to do this.',
    );
  });

  it('offers a retry when the users fail to load', async () => {
    server.use(
      http.get('/work-orders/assignees', () =>
        HttpResponse.json({}, { status: 500 }),
      ),
    );
    renderDialog();

    expect(
      await screen.findByText('Could not load users.'),
    ).toBeInTheDocument();

    mockUsers();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole('button', { name: 'Retry loading users' }),
    );
    const combobox = await screen.findByRole('combobox');
    await waitFor(() => expect(combobox).toBeEnabled());
    expect(screen.queryByText('Could not load users.')).not.toBeInTheDocument();
  });
});

function assignedWorkOrder(assignedToUserId: string) {
  return {
    id: 'wo-1',
    assetId: 'asset-1',
    maintenancePlanId: null,
    status: 'ASSIGNED',
    source: 'MANUAL',
    priority: 'HIGH',
    assignedToUserId,
    description: 'Replace worn seal',
    openedAt: '2026-01-01T00:00:00.000Z',
    assignedAt: '2026-01-02T00:00:00.000Z',
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    totalCost: null,
    aiNote: null,
    blockReason: null,
    parts: [],
  };
}
