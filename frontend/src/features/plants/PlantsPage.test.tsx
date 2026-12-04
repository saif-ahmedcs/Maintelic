import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import PlantsPage from './PlantsPage';
import type { Plant } from './api';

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

afterEach(async () => {
  server.use(
    http.post('/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
  await signOut();
});

function renderPage(initialEntry = '/app/plants') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <PlantsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function signInAs(roles: string[]) {
  mockSession(roles);
  await signIn({ accessToken: 'token', refreshToken: 'refresh' });
}

function makePlant(overrides: Partial<Plant> = {}): Plant {
  return {
    id: 'plant-1',
    name: 'Alexandria Plant',
    address: '123 Industrial Rd',
    ...overrides,
  };
}

function pageOf(
  plants: Plant[],
  meta: Partial<{ page: number; totalPages: number; total: number }> = {},
) {
  return {
    data: plants,
    meta: {
      page: 1,
      limit: 20,
      total: plants.length,
      totalPages: plants.length > 0 ? 1 : 0,
      ...meta,
    },
  };
}

function serverError(
  status: number,
  message: string | string[],
  error = 'Error',
) {
  return HttpResponse.json(
    { statusCode: status, error, message, path: '/plants' },
    { status },
  );
}

describe('PlantsPage', () => {
  it('shows a loading skeleton, then the plants, and has no axe violations', async () => {
    await signInAs(['ADMIN']);
    server.use(
      http.get('/plants', () =>
        HttpResponse.json(
          pageOf([
            makePlant(),
            makePlant({ id: 'plant-2', name: 'Cairo Plant', address: null }),
          ]),
        ),
      ),
    );

    const { container } = renderPage();

    expect(
      container.querySelectorAll('tbody tr [aria-hidden="true"]').length,
    ).toBeGreaterThan(0);

    const row = await screen.findByRole('row', { name: /Alexandria Plant/ });
    expect(within(row).getByText('123 Industrial Rd')).toBeInTheDocument();
    // A plant without an address shows a dash, not "null".
    const emptyAddressRow = screen.getByRole('row', { name: /Cairo Plant/ });
    expect(within(emptyAddressRow).getByText('—')).toBeInTheDocument();
    expect(screen.queryByText('null')).not.toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('requests plants sorted by name and re-sorts when the direction changes', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    const seen: Array<{ sortBy: string | null; sortDir: string | null }> = [];
    server.use(
      http.get('/plants', ({ request }) => {
        const url = new URL(request.url);
        seen.push({
          sortBy: url.searchParams.get('sortBy'),
          sortDir: url.searchParams.get('sortDir'),
        });
        return HttpResponse.json(pageOf([makePlant()]));
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    expect(seen[0]).toEqual({ sortBy: 'plant.name', sortDir: 'ASC' });

    await user.selectOptions(screen.getByLabelText('Sort by name'), 'DESC');

    await waitFor(() =>
      expect(seen.at(-1)).toEqual({ sortBy: 'plant.name', sortDir: 'DESC' }),
    );
  });

  it('shows an empty state with an Add plant action for an administrator', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    server.use(http.get('/plants', () => HttpResponse.json(pageOf([]))));

    renderPage();

    expect(await screen.findByText('No plants yet')).toBeInTheDocument();
    const addButtons = screen.getAllByRole('button', { name: 'Add plant' });
    expect(addButtons).toHaveLength(2);
    await user.click(addButtons[1]);
    expect(
      screen.getByRole('dialog', { name: 'Add plant' }),
    ).toBeInTheDocument();
  });

  it('shows the load error with a working retry', async () => {
    const user = userEvent.setup();
    await signInAs(['SUPERVISOR']);
    let calls = 0;
    server.use(
      http.get('/plants', () => {
        calls += 1;
        return calls === 1
          ? serverError(409, 'Boom from the server')
          : HttpResponse.json(pageOf([makePlant()]));
      }),
    );

    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Boom from the server',
    );

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('row', { name: /Alexandria Plant/ }),
    ).toBeInTheDocument();
  });

  it.each(['VIEWER', 'TECHNICIAN'])(
    'hides every write action from a %s',
    async (role) => {
      await signInAs([role]);
      server.use(
        http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      );

      renderPage();

      await screen.findByRole('row', { name: /Alexandria Plant/ });
      expect(
        screen.queryByRole('button', { name: /^Add plant$/ }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /^Edit / }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /^Delete / }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('columnheader', { name: 'Actions' }),
      ).not.toBeInTheDocument();
    },
  );

  it('creates a plant, sends the entered fields, refreshes the list and confirms success', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    const plants: Plant[] = [];
    let body: unknown;
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf(plants))),
      http.post('/plants', async ({ request }) => {
        body = await request.json();
        const created = makePlant({
          id: 'plant-new',
          ...(body as Partial<Plant>),
        });
        plants.push(created);
        return HttpResponse.json(created, { status: 201 });
      }),
    );

    renderPage();
    await screen.findByText('No plants yet');

    await user.click(screen.getAllByRole('button', { name: 'Add plant' })[0]);
    const dialog = screen.getByRole('dialog', { name: 'Add plant' });
    await user.type(within(dialog).getByLabelText('Name'), '  Giza Plant ');
    await user.type(within(dialog).getByLabelText(/Address/), '9 Pyramid St');
    await user.click(within(dialog).getByRole('button', { name: 'Add plant' }));

    expect(
      await screen.findByRole('row', { name: /Giza Plant/ }),
    ).toBeInTheDocument();
    expect(body).toEqual({ name: 'Giza Plant', address: '9 Pyramid St' });
    expect(screen.getByRole('status')).toHaveTextContent('Giza Plant created.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('omits a blank address when creating', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    let body: unknown;
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.post('/plants', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          makePlant({ id: 'p2', name: 'Name only', address: null }),
          { status: 201 },
        );
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(screen.getByRole('button', { name: 'Add plant' }));
    const dialog = screen.getByRole('dialog', { name: 'Add plant' });
    await user.type(within(dialog).getByLabelText('Name'), 'Name only');
    await user.click(within(dialog).getByRole('button', { name: 'Add plant' }));

    await screen.findByRole('status');
    expect(body).toEqual({ name: 'Name only' });
  });

  it('blocks submit with a required-name error and sends no request', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    let posted = false;
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.post('/plants', () => {
        posted = true;
        return HttpResponse.json(makePlant(), { status: 201 });
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(screen.getByRole('button', { name: 'Add plant' }));
    const dialog = screen.getByRole('dialog', { name: 'Add plant' });
    await user.type(within(dialog).getByLabelText('Name'), '   ');
    await user.click(within(dialog).getByRole('button', { name: 'Add plant' }));

    expect(await within(dialog).findByText('Name is required')).toBeVisible();
    expect(posted).toBe(false);

    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'x'.repeat(256));
    await user.click(within(dialog).getByRole('button', { name: 'Add plant' }));
    expect(
      await within(dialog).findByText('Name must be 255 characters or fewer'),
    ).toBeVisible();
    expect(posted).toBe(false);
  });

  it('shows a server validation error against the field it belongs to', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.post('/plants', () =>
        serverError(
          400,
          ['address must be shorter than or equal to 255 characters'],
          'Bad Request',
        ),
      ),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(screen.getByRole('button', { name: 'Add plant' }));
    const dialog = screen.getByRole('dialog', { name: 'Add plant' });
    await user.type(within(dialog).getByLabelText('Name'), 'Valid');
    await user.click(within(dialog).getByRole('button', { name: 'Add plant' }));

    expect(
      await within(dialog).findByText(
        'must be shorter than or equal to 255 characters',
      ),
    ).toBeVisible();
    // Dialog stays open so the input is not lost.
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Valid');
  });

  it('shows a permission error from the server without closing the dialog', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.post('/plants', () =>
        serverError(403, 'You do not have permission', 'Forbidden'),
      ),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(screen.getByRole('button', { name: 'Add plant' }));
    const dialog = screen.getByRole('dialog', { name: 'Add plant' });
    await user.type(within(dialog).getByLabelText('Name'), 'Valid');
    await user.click(within(dialog).getByRole('button', { name: 'Add plant' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'You do not have permission to do this.',
    );
  });

  it('edits a plant, sending only the changed fields', async () => {
    const user = userEvent.setup();
    await signInAs(['SUPERVISOR']);
    let current = makePlant();
    let body: unknown;
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([current]))),
      http.patch('/plants/plant-1', async ({ request }) => {
        body = await request.json();
        current = { ...current, ...(body as Partial<Plant>) };
        return HttpResponse.json(current);
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(
      screen.getByRole('button', { name: 'Edit Alexandria Plant' }),
    );

    const dialog = screen.getByRole('dialog', {
      name: 'Edit Alexandria Plant',
    });
    expect(within(dialog).getByLabelText('Name')).toHaveValue(
      'Alexandria Plant',
    );
    expect(within(dialog).getByLabelText(/Address/)).toHaveValue(
      '123 Industrial Rd',
    );

    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'Alex Plant');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(
      await screen.findByRole('row', { name: /Alex Plant/ }),
    ).toBeInTheDocument();
    expect(body).toEqual({ name: 'Alex Plant' });
    expect(screen.getByRole('status')).toHaveTextContent('Alex Plant updated.');
  });

  it('clears an address by sending null', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    let current = makePlant();
    let body: unknown;
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([current]))),
      http.patch('/plants/plant-1', async ({ request }) => {
        body = await request.json();
        current = { ...current, address: null };
        return HttpResponse.json(current);
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(
      screen.getByRole('button', { name: 'Edit Alexandria Plant' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Edit Alexandria Plant',
    });
    await user.clear(within(dialog).getByLabelText(/Address/));
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    await screen.findByRole('status');
    expect(body).toEqual({ address: null });
    expect(
      within(screen.getByRole('row', { name: /Alexandria Plant/ })).getByText(
        '—',
      ),
    ).toBeInTheDocument();
  });

  it('does not send a request when nothing was changed', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    let patched = false;
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.patch('/plants/plant-1', () => {
        patched = true;
        return HttpResponse.json(makePlant());
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(
      screen.getByRole('button', { name: 'Edit Alexandria Plant' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Edit Alexandria Plant',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    await screen.findByRole('row', { name: /Alexandria Plant/ });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(patched).toBe(false);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('tells the user when the plant being edited was deleted elsewhere', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.patch('/plants/plant-1', () =>
        serverError(404, 'Plant plant-1 not found', 'Not Found'),
      ),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(
      screen.getByRole('button', { name: 'Edit Alexandria Plant' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Edit Alexandria Plant',
    });
    await user.type(within(dialog).getByLabelText('Name'), ' 2');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'This plant no longer exists.',
    );
  });

  it('deletes a plant after confirmation and refreshes the list', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    let plants = [
      makePlant(),
      makePlant({ id: 'plant-2', name: 'Cairo Plant', address: null }),
    ];
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf(plants))),
      http.delete('/plants/plant-2', () => {
        plants = plants.filter((plant) => plant.id !== 'plant-2');
        return new HttpResponse(null, { status: 200 });
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Cairo Plant/ });
    await user.click(
      screen.getByRole('button', { name: 'Delete Cairo Plant' }),
    );

    const dialog = screen.getByRole('dialog', { name: 'Delete Cairo Plant?' });
    await user.click(
      within(dialog).getByRole('button', { name: 'Delete plant' }),
    );

    await screen.findByRole('status');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Cairo Plant deleted.',
    );
    expect(
      screen.queryByRole('row', { name: /Cairo Plant/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('row', { name: /Alexandria Plant/ }),
    ).toBeInTheDocument();
  });

  it('keeps the plant and explains why when it still has locations (409)', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.delete('/plants/plant-1', () =>
        serverError(
          409,
          'This operation violates a related record constraint',
          'Conflict',
        ),
      ),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(
      screen.getByRole('button', { name: 'Delete Alexandria Plant' }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Delete Alexandria Plant?',
    });
    await user.click(
      within(dialog).getByRole('button', { name: 'Delete plant' }),
    );

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /still has locations/,
    );
    expect(
      screen.getByRole('row', { name: /Alexandria Plant/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('cancelling the delete dialog sends nothing', async () => {
    const user = userEvent.setup();
    await signInAs(['ADMIN']);
    let deleted = false;
    server.use(
      http.get('/plants', () => HttpResponse.json(pageOf([makePlant()]))),
      http.delete('/plants/plant-1', () => {
        deleted = true;
        return new HttpResponse(null, { status: 200 });
      }),
    );

    renderPage();
    await screen.findByRole('row', { name: /Alexandria Plant/ });
    await user.click(
      screen.getByRole('button', { name: 'Delete Alexandria Plant' }),
    );
    await user.click(screen.getByRole('button', { name: 'Keep plant' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(deleted).toBe(false);
  });

  it('steps back to the last page when the current page becomes empty', async () => {
    await signInAs(['ADMIN']);
    server.use(
      http.get('/plants', ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page'));
        return page === 2
          ? HttpResponse.json(pageOf([], { page: 2, total: 1, totalPages: 1 }))
          : HttpResponse.json(
              pageOf([makePlant()], { page: 1, total: 1, totalPages: 1 }),
            );
      }),
    );

    renderPage('/app/plants?page=2');

    expect(
      await screen.findByRole('row', { name: /Alexandria Plant/ }),
    ).toBeInTheDocument();
  });
});
