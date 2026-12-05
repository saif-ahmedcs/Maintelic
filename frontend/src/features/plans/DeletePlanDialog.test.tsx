import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, delay, http } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import { signOut } from '../../lib/auth/session';
import type { MaintenancePlan } from './api';
import { DeletePlanDialog } from './DeletePlanDialog';

const PLAN: MaintenancePlan = {
  id: 'plan-1',
  assetId: 'asset-1',
  name: 'Quarterly lubrication',
  intervalDays: 90,
  lastCompletedAt: null,
  nextDueAt: '2026-12-01T00:00:00.000Z',
  active: true,
};

afterEach(async () => {
  server.use(
    http.post('/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
  await signOut();
});

function workOrdersTotal(total: number) {
  return HttpResponse.json({
    data: [],
    meta: { page: 1, limit: 1, total, totalPages: total },
  });
}

function mockWorkOrders(total: number) {
  server.use(http.get('/work-orders', () => workOrdersTotal(total)));
}

function conflict() {
  return HttpResponse.json(
    {
      statusCode: 409,
      error: 'Conflict',
      message: 'This operation violates a related record constraint',
    },
    { status: 409 },
  );
}

function renderDialog(
  props: Partial<React.ComponentProps<typeof DeletePlanDialog>> = {},
) {
  const onClose = vi.fn();
  const onDeleted = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <DeletePlanDialog
          open
          onClose={onClose}
          onDeleted={onDeleted}
          plan={PLAN}
          workOrdersHref="/plans/plan-1"
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, onClose, onDeleted, invalidate };
}

async function confirmButton() {
  const button = await screen.findByRole('button', { name: 'Delete plan' });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

describe('DeletePlanDialog', () => {
  it('asks for confirmation and explains what deletion removes', async () => {
    mockWorkOrders(0);
    renderDialog();

    const dialog = await screen.findByRole('dialog', {
      name: 'Delete Quarterly lubrication?',
    });
    expect(dialog).toHaveTextContent('and its checklist tasks');
    expect(dialog).toHaveTextContent('cannot be undone');
    expect(dialog).toHaveTextContent('recorded in the audit log');
    expect(
      within(dialog).getByRole('button', { name: 'Keep plan' }),
    ).toBeEnabled();
  });

  it('does not call the API until the user confirms', async () => {
    let deleteCalled = false;
    mockWorkOrders(0);
    server.use(
      http.delete('/maintenance-plans/:id', () => {
        deleteCalled = true;
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const { onClose } = renderDialog();

    await confirmButton();
    await userEvent.click(screen.getByRole('button', { name: 'Keep plan' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(deleteCalled).toBe(false);
  });

  it('checks work orders for this plan only, limited to one row', async () => {
    let query: URLSearchParams | undefined;
    server.use(
      http.get('/work-orders', ({ request }) => {
        query = new URL(request.url).searchParams;
        return workOrdersTotal(0);
      }),
    );
    renderDialog();

    await waitFor(() => expect(query).toBeDefined());
    expect(query?.get('maintenancePlanId')).toBe('plan-1');
    expect(query?.get('limit')).toBe('1');
    // No status filter: completed and cancelled work orders block deletion too.
    expect(query?.has('status')).toBe(false);
  });

  it('disables deletion while checking', async () => {
    server.use(
      http.get('/work-orders', async () => {
        await delay('infinite');
        return workOrdersTotal(0);
      }),
    );
    renderDialog();

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Checking for work orders',
    );
    expect(screen.getByRole('button', { name: 'Delete plan' })).toBeDisabled();
  });

  it.each([
    [1, '1 work order was raised from it'],
    [3, '3 work orders were raised from it'],
  ])(
    'blocks deletion and explains why when %i work order(s) exist',
    async (count, text) => {
      let deleteCalled = false;
      mockWorkOrders(count);
      server.use(
        http.delete('/maintenance-plans/:id', () => {
          deleteCalled = true;
          return new HttpResponse(null, { status: 200 });
        }),
      );
      renderDialog();

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('This plan cannot be deleted because');
      expect(alert).toHaveTextContent(text);
      expect(alert).toHaveTextContent('kept as maintenance history');
      expect(
        within(alert).getByRole('link', { name: 'View work orders' }),
      ).toHaveAttribute('href', '/plans/plan-1');
      expect(
        screen.getByRole('button', { name: 'Delete plan' }),
      ).toBeDisabled();
      expect(deleteCalled).toBe(false);
    },
  );

  it('omits the work orders link where the history is already on screen', async () => {
    mockWorkOrders(2);
    renderDialog({ workOrdersHref: undefined });

    const alert = await screen.findByRole('alert');
    expect(
      within(alert).queryByRole('link', { name: 'View work orders' }),
    ).not.toBeInTheDocument();
  });

  it('deletes, then reports it and refreshes plans and alerts', async () => {
    mockWorkOrders(0);
    let deletedPath: string | undefined;
    server.use(
      http.delete('/maintenance-plans/:id', ({ request }) => {
        deletedPath = new URL(request.url).pathname;
        // The real backend answers 200 with an empty body, not 204.
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const { onDeleted, onClose, invalidate } = renderDialog();

    await userEvent.click(await confirmButton());

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(PLAN));
    expect(deletedPath).toBe('/maintenance-plans/plan-1');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['maintenance-plans', 'list'],
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] });
  });

  it('shows a loading state and ignores dismissal while deleting', async () => {
    mockWorkOrders(0);
    server.use(
      http.delete('/maintenance-plans/:id', async () => {
        await delay(150);
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const { onClose, onDeleted } = renderDialog();

    await userEvent.click(await confirmButton());

    expect(screen.getByRole('button', { name: 'Keep plan' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the server refusal (409) when a work order appears after the check', async () => {
    mockWorkOrders(0);
    server.use(http.delete('/maintenance-plans/:id', () => conflict()));
    const { onDeleted, onClose, invalidate } = renderDialog();

    await userEvent.click(await confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Work orders raised from this plan still reference it, so it cannot be deleted.',
    );
    expect(onDeleted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // The lists are refreshed so they reflect the server's current state.
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['maintenance-plans'],
    });
  });

  it('says so when the plan was already deleted by someone else (404)', async () => {
    mockWorkOrders(0);
    server.use(
      http.delete('/maintenance-plans/:id', () =>
        HttpResponse.json(
          {
            statusCode: 404,
            error: 'Not Found',
            message: 'Maintenance plan plan-1 not found',
          },
          { status: 404 },
        ),
      ),
    );
    const { onDeleted, invalidate } = renderDialog();

    await userEvent.click(await confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This maintenance plan no longer exists.',
    );
    expect(onDeleted).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['maintenance-plans'],
    });
  });

  it('tells the user when they lack permission (403)', async () => {
    mockWorkOrders(0);
    server.use(
      http.delete('/maintenance-plans/:id', () =>
        HttpResponse.json(
          { statusCode: 403, error: 'Forbidden', message: 'Forbidden' },
          { status: 403 },
        ),
      ),
    );
    renderDialog();

    await userEvent.click(await confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission to do this.',
    );
  });

  it('shows a server failure (500) without closing, and allows a retry', async () => {
    mockWorkOrders(0);
    let attempts = 0;
    server.use(
      http.delete('/maintenance-plans/:id', () => {
        attempts += 1;
        return attempts === 1
          ? HttpResponse.json(
              {
                statusCode: 500,
                error: 'Internal Server Error',
                message: 'x',
              },
              { status: 500 },
            )
          : new HttpResponse(null, { status: 200 });
      }),
    );
    const { onDeleted } = renderDialog();

    await userEvent.click(await confirmButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong on our side.',
    );
    expect(onDeleted).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Delete plan' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(PLAN));
  });

  it('shows a network failure', async () => {
    mockWorkOrders(0);
    server.use(
      http.delete('/maintenance-plans/:id', () => HttpResponse.error()),
    );
    renderDialog();

    await userEvent.click(await confirmButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Unable to reach the server.',
    );
  });

  it('still lets the server decide when the work order check itself fails', async () => {
    server.use(
      http.get('/work-orders', () =>
        HttpResponse.json(
          { statusCode: 500, error: 'Internal Server Error', message: 'x' },
          { status: 500 },
        ),
      ),
    );
    renderDialog();

    expect(
      await screen.findByText(/Could not check for work orders/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete plan' })).toBeEnabled();
  });

  it('has no axe violations when confirming or when blocked', async () => {
    mockWorkOrders(0);
    const confirming = renderDialog();
    await confirmButton();
    expect(await axe(document.body)).toHaveNoViolations();
    confirming.unmount();

    mockWorkOrders(2);
    renderDialog();
    await screen.findByRole('alert');
    expect(await axe(document.body)).toHaveNoViolations();
  });
});
