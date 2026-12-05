import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import type { Plant } from '../plants/api';
import type { Location } from './api';
import { EditLocationDialog } from './EditLocationDialog';

const PLANTS: Plant[] = [
  { id: 'plant-a', name: 'Alexandria', address: null },
  { id: 'plant-b', name: 'Borg', address: null },
];

const HALL: Location = {
  id: 'hall',
  plantId: 'plant-a',
  name: 'Main Hall',
  parentLocationId: null,
};
const BAY: Location = {
  id: 'bay',
  plantId: 'plant-a',
  name: 'Bay 2',
  parentLocationId: 'hall',
};
const CELL: Location = {
  id: 'cell',
  plantId: 'plant-a',
  name: 'Cell A',
  parentLocationId: 'bay',
};
const ANNEX: Location = {
  id: 'annex',
  plantId: 'plant-a',
  name: 'Annex',
  parentLocationId: null,
};
const YARD: Location = {
  id: 'yard',
  plantId: 'plant-b',
  name: 'Yard',
  parentLocationId: null,
};
const LOCATIONS = [HALL, BAY, CELL, ANNEX, YARD];

function renderDialog(location: Location) {
  const onClose = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <EditLocationDialog
        open
        onClose={onClose}
        location={location}
        plants={PLANTS}
        locations={LOCATIONS}
      />
    </QueryClientProvider>,
  );
  return { onClose };
}

describe('EditLocationDialog', () => {
  it('has no axe violations when open (17.1)', async () => {
    renderDialog(BAY);
    const dialog = await screen.findByRole('dialog');
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it('shows the plant read-only, since the backend cannot move a location between plants', () => {
    renderDialog(BAY);
    const plant = screen.getByLabelText('Plant');
    expect(plant).toHaveValue('Alexandria');
    expect(plant).toBeDisabled();
  });

  it('never offers the location itself, its descendants, or another plant as parent', async () => {
    const user = userEvent.setup();
    renderDialog(BAY);

    await user.click(screen.getByLabelText('Parent location'));
    const listbox = await screen.findByRole('listbox');
    const labels = within(listbox)
      .getAllByRole('option')
      .map((o) => o.textContent);

    // Not: Bay 2 (self), Cell A (descendant), Yard (other plant).
    expect(labels).toEqual(['No parent (top level)', 'Annex', 'Main Hall']);
  });

  it('sends only the changed name', async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.patch('/locations/bay', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...BAY, name: 'Bay 3' });
      }),
    );
    const { onClose } = renderDialog(BAY);

    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Bay 3');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(body).toEqual({ name: 'Bay 3' });
  });

  it('sends the new parent id when the parent changes', async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.patch('/locations/bay', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...BAY, parentLocationId: 'annex' });
      }),
    );
    const { onClose } = renderDialog(BAY);

    await user.click(screen.getByLabelText('Parent location'));
    await user.click(await screen.findByRole('option', { name: 'Annex' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(body).toEqual({ parentLocationId: 'annex' });
  });

  it('sends null to move a location back to the top level', async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.patch('/locations/bay', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...BAY, parentLocationId: null });
      }),
    );
    const { onClose } = renderDialog(BAY);

    await user.click(screen.getByLabelText('Parent location'));
    await user.click(
      await screen.findByRole('option', { name: 'No parent (top level)' }),
    );
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(body).toEqual({ parentLocationId: null });
  });

  it('closes without a request when nothing changed', async () => {
    const user = userEvent.setup();
    let called = false;
    server.use(
      http.patch('/locations/bay', () => {
        called = true;
        return HttpResponse.json(BAY);
      }),
    );
    const { onClose } = renderDialog(BAY);

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(onClose).toHaveBeenCalled();
    expect(called).toBe(false);
  });

  it('requires a name', async () => {
    const user = userEvent.setup();
    renderDialog(BAY);

    await user.clear(screen.getByLabelText('Name'));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Name is required')).toBeInTheDocument();
  });

  it('shows a backend rejection and keeps the dialog open', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch('/locations/bay', () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: 'Bad Request',
            message: 'Parent location must belong to the same plant',
          },
          { status: 400 },
        ),
      ),
    );
    const { onClose } = renderDialog(BAY);

    await user.click(screen.getByLabelText('Parent location'));
    await user.click(await screen.findByRole('option', { name: 'Annex' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Parent location must belong to the same plant',
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
