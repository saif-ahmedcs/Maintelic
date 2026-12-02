import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import { PlanTaskDialog } from './PlanTaskDialog';
import type { MaintenanceTask } from './api';

const TASK: MaintenanceTask = {
  id: 'task-1',
  description: 'Check lubrication',
  orderIndex: 0,
};

function renderDialog(
  props: Partial<React.ComponentProps<typeof PlanTaskDialog>> = {},
) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <PlanTaskDialog
        open
        onClose={onClose}
        onSaved={onSaved}
        planId="plan-1"
        task={null}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { onClose, onSaved };
}

describe('PlanTaskDialog', () => {
  it('has no axe violations when open', async () => {
    const add = renderDialogContainer(null);
    await screen.findByRole('dialog');
    expect(await axe(add)).toHaveNoViolations();
  });

  it('adds a task: posts the trimmed description, then reports and closes', async () => {
    const user = userEvent.setup();
    let body: unknown = null;
    server.use(
      http.post('/maintenance-plans/plan-1/tasks', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          { id: 'task-9', description: 'Grease bearings', orderIndex: 3 },
          { status: 201 },
        );
      }),
    );
    const { onClose, onSaved } = renderDialog();

    expect(
      screen.getByRole('dialog', { name: 'Add task' }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('Description'), '  Grease bearings ');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith('created'));
    expect(body).toEqual({ description: 'Grease bearings' });
    expect(onClose).toHaveBeenCalled();
  });

  it('edits a task: prefills, patches the task of this plan, then reports', async () => {
    const user = userEvent.setup();
    let body: unknown = null;
    server.use(
      http.patch(
        '/maintenance-plans/plan-1/tasks/task-1',
        async ({ request }) => {
          body = await request.json();
          return HttpResponse.json({ ...TASK, description: 'Inspect seals' });
        },
      ),
    );
    const { onSaved } = renderDialog({ task: TASK });

    expect(
      screen.getByRole('dialog', { name: 'Edit task' }),
    ).toBeInTheDocument();
    const input = screen.getByLabelText('Description');
    expect(input).toHaveValue('Check lubrication');
    await user.clear(input);
    await user.type(input, 'Inspect seals');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith('updated'));
    expect(body).toEqual({ description: 'Inspect seals' });
  });

  it('rejects an empty or whitespace-only description without calling the API', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post('/maintenance-plans/plan-1/tasks', () => {
        calls += 1;
        return HttpResponse.json({});
      }),
    );
    renderDialog();

    await user.click(screen.getByRole('button', { name: 'Add task' }));
    expect(
      await screen.findByText('Description is required'),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Description'), '   ');
    await user.click(screen.getByRole('button', { name: 'Add task' }));
    expect(
      await screen.findByText('Description is required'),
    ).toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it('rejects a description over 255 characters without calling the API', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post('/maintenance-plans/plan-1/tasks', () => {
        calls += 1;
        return HttpResponse.json({});
      }),
    );
    renderDialog();

    await user.click(screen.getByLabelText('Description'));
    await user.paste('x'.repeat(256));
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    expect(
      await screen.findByText('Description must be 255 characters or fewer'),
    ).toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it('shows a server validation error against the field and stays open', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/maintenance-plans/plan-1/tasks', () =>
        HttpResponse.json(
          {
            message: [
              'description must be shorter than or equal to 255 characters',
            ],
          },
          { status: 400 },
        ),
      ),
    );
    const { onClose, onSaved } = renderDialog();

    await user.type(screen.getByLabelText('Description'), 'Something');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    expect(
      await screen.findByText(/must be shorter than or equal to 255/),
    ).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('explains a 404 (plan or task removed) and a 403, and stays open', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch('/maintenance-plans/plan-1/tasks/task-1', () =>
        HttpResponse.json({ message: 'Task not found' }, { status: 404 }),
      ),
    );
    const { onSaved } = renderDialog({ task: TASK });

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /no longer exists/,
    );

    server.use(
      http.patch('/maintenance-plans/plan-1/tasks/task-1', () =>
        HttpResponse.json({ message: 'Forbidden' }, { status: 403 }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission to do this.',
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('shows a generic message for a server error', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/maintenance-plans/plan-1/tasks', () =>
        HttpResponse.json({ message: 'Boom' }, { status: 500 }),
      ),
    );
    renderDialog();

    await user.type(screen.getByLabelText('Description'), 'Something');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Something went wrong on our side/,
    );
  });
});

function renderDialogContainer(task: MaintenanceTask | null) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <PlanTaskDialog open onClose={() => {}} planId="plan-1" task={task} />
    </QueryClientProvider>,
  ).container;
}
