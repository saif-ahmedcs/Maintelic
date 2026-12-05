import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import type { Plant } from '../plants/api';
import type { Location } from './api';
import LocationsPage from './LocationsPage';

const PLANTS: Plant[] = [
  { id: 'plant-a', name: 'Alexandria', address: '123 Industrial Rd' },
  { id: 'plant-b', name: 'Borg', address: null },
];

function loc(
  id: string,
  name: string,
  plantId = 'plant-a',
  parentLocationId: string | null = null,
): Location {
  return { id, name, plantId, parentLocationId };
}

const HALL = loc('hall', 'Main Hall');
const BAY = loc('bay', 'Bay 2', 'plant-a', 'hall');
const YARD = loc('yard', 'Yard', 'plant-b');

function mockSession(roles: string[]) {
  server.use(
    http.get('/auth/me', () =>
      HttpResponse.json({
        id: 'user-1',
        email: 'user@plant.example',
        roles,
      }),
    ),
  );
}

function paged<T>(all: T[], request: Request) {
  const url = new URL(request.url);
  const page = Number(url.searchParams.get('page') ?? 1);
  const limit = Number(url.searchParams.get('limit') ?? 20);
  return HttpResponse.json({
    data: all.slice((page - 1) * limit, page * limit),
    meta: {
      page,
      limit,
      total: all.length,
      totalPages: Math.ceil(all.length / limit),
    },
  });
}

function mockData(locations: Location[], plants: Plant[] = PLANTS) {
  server.use(
    http.get('/locations', ({ request }) => paged(locations, request)),
    http.get('/plants', ({ request }) => paged(plants, request)),
  );
}

afterEach(async () => {
  server.use(
    http.post('/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
  await signOut();
});

async function renderPage(roles: string[] = ['ADMIN'], url = '/app/locations') {
  mockSession(roles);
  await signIn({ accessToken: 'token', refreshToken: 'refresh' });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <LocationsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('LocationsPage', () => {
  it('has no axe violations when the list is loaded (17.1)', async () => {
    mockData([HALL, BAY, YARD]);
    const { container } = await renderPage();
    await screen.findByRole('row', { name: /^Main Hall/ });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists locations with plant name and address, parent, and sub-location count', async () => {
    mockData([BAY, YARD, HALL]);
    await renderPage();

    const hall = await screen.findByRole('row', { name: /^Main Hall/ });
    expect(within(hall).getByText('Alexandria')).toBeInTheDocument();
    expect(within(hall).getByText('123 Industrial Rd')).toBeInTheDocument();
    expect(within(hall).getByText('1')).toBeInTheDocument(); // Bay 2

    const bay = screen.getByRole('row', { name: /^Bay 2/ });
    expect(within(bay).getByText('Main Hall')).toBeInTheDocument(); // parent

    const yard = screen.getByRole('row', { name: /^Yard/ });
    expect(within(yard).getByText('Borg')).toBeInTheDocument();
  });

  it('orders sub-locations directly after their parent', async () => {
    mockData([YARD, BAY, HALL]);
    await renderPage();

    await screen.findByRole('row', { name: /^Main Hall/ });
    const names = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[0].textContent);
    expect(names).toEqual(['Main Hall', 'Bay 2', 'Yard']);
  });

  it('shows a loading state, not the empty message, while fetching', async () => {
    server.use(
      http.get('/locations', async ({ request }) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return paged([HALL], request);
      }),
      http.get('/plants', ({ request }) => paged(PLANTS, request)),
    );
    await renderPage();

    expect(screen.queryByText(/No locations yet/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add location' })).toBeDisabled();
    await screen.findByRole('row', { name: /^Main Hall/ });
  });

  it('shows an empty state with the next action when there are no locations', async () => {
    mockData([]);
    await renderPage();

    expect(
      await screen.findByText(
        'No locations yet. Add one to start placing assets.',
      ),
    ).toBeInTheDocument();
  });

  it('explains that a plant is needed first when there are no plants', async () => {
    mockData([], []);
    await renderPage();

    expect(await screen.findByText('No plants yet')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Add location' }),
    ).not.toBeInTheDocument();
  });

  it('shows an error with the server message and recovers on retry', async () => {
    const user = userEvent.setup();
    let failing = true;
    server.use(
      http.get('/locations', ({ request }) =>
        failing
          ? HttpResponse.json(
              { statusCode: 500, error: 'Internal Server Error', message: 'x' },
              { status: 500 },
            )
          : paged([HALL], request),
      ),
      http.get('/plants', ({ request }) => paged(PLANTS, request)),
    );
    await renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong on our side.',
    );

    failing = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('row', { name: /^Main Hall/ });
  });

  it('shows the error state when plants fail to load', async () => {
    server.use(
      http.get('/locations', ({ request }) => paged([HALL], request)),
      http.get('/plants', () =>
        HttpResponse.json(
          { statusCode: 500, error: 'Internal Server Error', message: 'x' },
          { status: 500 },
        ),
      ),
    );
    await renderPage();

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('filters by plant and by name, and says so when nothing matches', async () => {
    const user = userEvent.setup();
    mockData([HALL, BAY, YARD]);
    await renderPage();
    await screen.findByRole('row', { name: /^Main Hall/ });

    await user.selectOptions(screen.getByLabelText('Plant'), 'Borg');
    expect(screen.queryByRole('row', { name: /^Main Hall/ })).toBeNull();
    expect(screen.getByRole('row', { name: /^Yard/ })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Plant'), 'All plants');
    await user.type(screen.getByLabelText('Search'), 'bay');
    expect(screen.getByRole('row', { name: /^Bay 2/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /^Yard/ })).toBeNull();

    await user.clear(screen.getByLabelText('Search'));
    await user.type(screen.getByLabelText('Search'), 'zzz');
    expect(
      screen.getByText('No locations match these filters.'),
    ).toBeInTheDocument();
  });

  it('ignores an unknown ?plant= value instead of showing nothing', async () => {
    mockData([HALL, YARD]);
    await renderPage(['ADMIN'], '/app/locations?plant=deleted-plant');

    expect(
      await screen.findByRole('row', { name: /^Main Hall/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /^Yard/ })).toBeInTheDocument();
  });

  it('loads every page from the API and paginates the full set', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 130 }, (_, i) =>
      loc(`l-${i}`, `Area ${String(i).padStart(3, '0')}`),
    );
    const requestedPages: number[] = [];
    server.use(
      http.get('/locations', ({ request }) => {
        requestedPages.push(
          Number(new URL(request.url).searchParams.get('page') ?? 1),
        );
        return paged(many, request);
      }),
      http.get('/plants', ({ request }) => paged(PLANTS, request)),
    );
    await renderPage();

    await screen.findByRole('row', { name: /Area 000/ });
    expect(requestedPages).toEqual([1, 2]); // 100 + 30: nothing truncated
    expect(screen.getByText('1–20 of 130')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('21–40 of 130')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Area 020/ })).toBeInTheDocument();
  });

  it('shows Add/Edit/Delete to an ADMIN', async () => {
    mockData([HALL]);
    await renderPage(['ADMIN']);

    await screen.findByRole('row', { name: /^Main Hall/ });
    expect(
      screen.getByRole('button', { name: 'Add location' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Edit Main Hall' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Delete Main Hall' }),
    ).toBeInTheDocument();
  });

  it('shows Add/Edit/Delete to a SUPERVISOR', async () => {
    mockData([HALL]);
    await renderPage(['SUPERVISOR']);

    await screen.findByRole('row', { name: /^Main Hall/ });
    expect(
      screen.getByRole('button', { name: 'Add location' }),
    ).toBeInTheDocument();
  });

  it.each([['TECHNICIAN'], ['VIEWER']])(
    'hides every management control from a %s',
    async (role) => {
      mockData([HALL]);
      await renderPage([role]);

      await screen.findByRole('row', { name: /^Main Hall/ });
      expect(
        screen.queryByRole('button', { name: 'Add location' }),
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

  it('creates a location and shows it in the list without a reload', async () => {
    const user = userEvent.setup();
    const store: Location[] = [HALL];
    let body: unknown;
    server.use(
      http.get('/locations', ({ request }) => paged(store, request)),
      http.get('/plants', ({ request }) => paged(PLANTS, request)),
      http.post('/locations', async ({ request }) => {
        body = await request.json();
        const input = body as { plantId: string; name: string };
        const created = loc('new', input.name, input.plantId);
        store.push(created);
        return HttpResponse.json(created, { status: 201 });
      }),
    );
    await renderPage();
    await screen.findByRole('row', { name: /^Main Hall/ });

    await user.click(screen.getByRole('button', { name: 'Add location' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add location' });
    await user.selectOptions(within(dialog).getByLabelText('Plant'), 'Borg');
    await user.type(within(dialog).getByLabelText('Name'), 'Boiler Room');
    await user.click(
      within(dialog).getByRole('button', { name: 'Add location' }),
    );

    expect(
      await screen.findByRole('row', { name: /^Boiler Room/ }),
    ).toBeInTheDocument();
    expect(body).toEqual({ plantId: 'plant-b', name: 'Boiler Room' });
  });

  it('edits a location and shows the server result in the list', async () => {
    const user = userEvent.setup();
    const store: Location[] = [HALL];
    server.use(
      http.get('/locations', ({ request }) => paged(store, request)),
      http.get('/plants', ({ request }) => paged(PLANTS, request)),
      http.patch('/locations/hall', async ({ request }) => {
        const input = (await request.json()) as { name: string };
        store[0] = { ...store[0], name: input.name };
        return HttpResponse.json(store[0]);
      }),
    );
    await renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Edit Main Hall' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Edit Main Hall',
    });
    const name = within(dialog).getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Turbine Hall');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(
      await screen.findByRole('row', { name: /^Turbine Hall/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /^Main Hall/ })).toBeNull();
  });

  it('deletes an unused location and removes it from the list', async () => {
    const user = userEvent.setup();
    const store: Location[] = [HALL, YARD];
    server.use(
      http.get('/locations', ({ request }) => paged(store, request)),
      http.get('/plants', ({ request }) => paged(PLANTS, request)),
      http.get('/assets', ({ request }) => paged([], request)),
      http.delete('/locations/yard', () => {
        store.splice(1, 1);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    await renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Delete Yard' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Delete Yard?' });
    const confirm = within(dialog).getByRole('button', {
      name: 'Delete location',
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await waitFor(() =>
      expect(screen.queryByRole('row', { name: /^Yard/ })).toBeNull(),
    );
    expect(screen.getByRole('row', { name: /^Main Hall/ })).toBeInTheDocument();
  });

  it('refuses to delete a location that still has sub-locations', async () => {
    const user = userEvent.setup();
    mockData([HALL, BAY]);
    server.use(http.get('/assets', ({ request }) => paged([], request)));
    await renderPage();

    await user.click(
      await screen.findByRole('button', { name: 'Delete Main Hall' }),
    );
    const dialog = await screen.findByRole('dialog', {
      name: 'Delete Main Hall?',
    });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '1 sub-location',
    );
    expect(
      within(dialog).getByRole('button', { name: 'Delete location' }),
    ).toBeDisabled();
  });
});
