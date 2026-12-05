import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import type { Plant } from '../plants/api';
import type { Location } from './api';
import { CreateLocationDialog } from './CreateLocationDialog';

const PLANTS: Plant[] = [
  { id: 'plant-a', name: 'Alexandria', address: null },
  { id: 'plant-b', name: 'Borg', address: '1 Industrial Rd' },
];

const LOCATIONS: Location[] = [
  { id: 'hall', plantId: 'plant-a', name: 'Main Hall', parentLocationId: null },
  { id: 'yard', plantId: 'plant-b', name: 'Yard', parentLocationId: null },
];

function renderDialog(
  props: Partial<Parameters<typeof CreateLocationDialog>[0]> = {},
) {
  const onClose = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <CreateLocationDialog
        open
        onClose={onClose}
        plants={PLANTS}
        locations={LOCATIONS}
        {...props}
      />
    </QueryClientProvider>,
  );
  return { onClose };
}

describe('CreateLocationDialog', () => {
  it('has no axe violations when open (17.1)', async () => {
    renderDialog();
    const dialog = await screen.findByRole('dialog');
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it('requires a plant and a name before sending anything', async () => {
    const user = userEvent.setup();
    let called = false;
    server.use(
      http.post('/locations', () => {
        called = true;
        return HttpResponse.json({});
      }),
    );
    renderDialog();

    await user.click(screen.getByRole('button', { name: 'Add location' }));

    expect(await screen.findByText('Plant is required')).toBeInTheDocument();
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(called).toBe(false);
  });

  it('rejects a name over 255 characters client-side', async () => {
    const user = userEvent.setup();
    renderDialog({ defaultPlantId: 'plant-a' });

    await user.click(screen.getByLabelText('Name'));
    await user.paste('x'.repeat(256));
    await user.click(screen.getByRole('button', { name: 'Add location' }));

    expect(
      await screen.findByText('Name must be 255 characters or fewer'),
    ).toBeInTheDocument();
  });

  it('keeps the parent picker disabled until a plant is chosen', () => {
    renderDialog();
    expect(screen.getByLabelText('Parent location')).toBeDisabled();
  });

  it('offers only parents from the chosen plant and clears the parent when the plant changes', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.selectOptions(screen.getByLabelText('Plant'), 'Alexandria');
    await user.click(screen.getByLabelText('Parent location'));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByRole('option', { name: 'Main Hall' })).toBe(
      within(listbox).getAllByRole('option')[1],
    );
    expect(
      within(listbox).queryByRole('option', { name: 'Yard' }),
    ).not.toBeInTheDocument();
    await user.click(
      within(listbox).getByRole('option', { name: 'Main Hall' }),
    );
    expect(screen.getByLabelText('Parent location')).toHaveValue('Main Hall');

    await user.selectOptions(screen.getByLabelText('Plant'), 'Borg');
    expect(screen.getByLabelText('Parent location')).toHaveValue(
      'No parent (top level)',
    );
  });

  it('creates a top-level location with just the plant and name', async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post('/locations', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          id: 'new',
          plantId: 'plant-a',
          name: 'Boiler Room',
          parentLocationId: null,
        });
      }),
    );
    const { onClose } = renderDialog();

    await user.selectOptions(screen.getByLabelText('Plant'), 'Alexandria');
    await user.type(screen.getByLabelText('Name'), '  Boiler Room  ');
    await user.click(screen.getByRole('button', { name: 'Add location' }));

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(body).toEqual({ plantId: 'plant-a', name: 'Boiler Room' });
  });

  it('sends the chosen parent and pre-selects the filtered plant', async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post('/locations', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({
          id: 'new',
          plantId: 'plant-a',
          name: 'Bay 2',
          parentLocationId: 'hall',
        });
      }),
    );
    const { onClose } = renderDialog({ defaultPlantId: 'plant-a' });

    expect(screen.getByLabelText('Plant')).toHaveValue('plant-a');
    await user.type(screen.getByLabelText('Name'), 'Bay 2');
    await user.click(screen.getByLabelText('Parent location'));
    await user.click(await screen.findByRole('option', { name: 'Main Hall' }));
    await user.click(screen.getByRole('button', { name: 'Add location' }));

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(body).toEqual({
      plantId: 'plant-a',
      name: 'Bay 2',
      parentLocationId: 'hall',
    });
  });

  it('shows a backend validation error against its field and keeps the dialog open', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/locations', () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: 'Bad Request',
            message: ['name must be shorter than or equal to 255 characters'],
          },
          { status: 400 },
        ),
      ),
    );
    const { onClose } = renderDialog({ defaultPlantId: 'plant-a' });

    await user.type(screen.getByLabelText('Name'), 'Boiler Room');
    await user.click(screen.getByRole('button', { name: 'Add location' }));

    expect(
      await screen.findByText(
        'must be shorter than or equal to 255 characters',
      ),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a backend rejection that has no field (e.g. plant no longer exists)', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('/locations', () =>
        HttpResponse.json(
          {
            statusCode: 404,
            error: 'Not Found',
            message: 'Plant plant-a not found',
          },
          { status: 404 },
        ),
      ),
    );
    const { onClose } = renderDialog({ defaultPlantId: 'plant-a' });

    await user.type(screen.getByLabelText('Name'), 'Boiler Room');
    await user.click(screen.getByRole('button', { name: 'Add location' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Plant plant-a not found',
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
