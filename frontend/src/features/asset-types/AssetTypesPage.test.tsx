import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import type { AssetType } from './api';
import AssetTypesPage from './AssetTypesPage';

const PUMP: AssetType = {
  id: 'type-pump',
  name: 'Pump',
  category: 'Rotating equipment',
};
const VALVE: AssetType = { id: 'type-valve', name: 'Valve', category: null };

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

function assetsPage(total: number) {
  return HttpResponse.json({
    data: [],
    meta: { page: 1, limit: 1, total, totalPages: total },
  });
}

/** In-memory stand-in for the API so list refreshes can be asserted. */
function mockApi(
  initial: AssetType[],
  assetCounts: Record<string, number> = {},
) {
  const store = initial.map((entry) => ({ ...entry }));
  const calls = { post: [] as unknown[], patch: [] as unknown[] };
  server.use(
    http.get('/asset-types', ({ request }) => paged(store, request)),
    http.get('/assets', ({ request }) => {
      const typeId = new URL(request.url).searchParams.get('assetTypeId');
      return assetsPage(assetCounts[typeId ?? ''] ?? 0);
    }),
    http.post('/asset-types', async ({ request }) => {
      const body = (await request.json()) as {
        name: string;
        category?: string;
      };
      calls.post.push(body);
      const created: AssetType = {
        id: `type-${store.length + 1}`,
        name: body.name,
        category: body.category ?? null,
      };
      store.push(created);
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch('/asset-types/:id', async ({ request, params }) => {
      const body = (await request.json()) as Partial<AssetType>;
      calls.patch.push(body);
      const row = store.find((entry) => entry.id === params.id)!;
      Object.assign(row, body);
      return HttpResponse.json(row);
    }),
    http.delete('/asset-types/:id', ({ params }) => {
      const index = store.findIndex((entry) => entry.id === params.id);
      store.splice(index, 1);
      // The real backend answers 200 with an empty body, not 204.
      return new HttpResponse(null, { status: 200 });
    }),
  );
  return { store, calls };
}

afterEach(async () => {
  server.use(
    http.post('/auth/logout', () => new HttpResponse(null, { status: 204 })),
  );
  await signOut();
});

async function renderPage(
  roles: string[] = ['ADMIN'],
  url = '/app/asset-types',
) {
  mockSession(roles);
  await signIn({ accessToken: 'token', refreshToken: 'refresh' });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <AssetTypesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('AssetTypesPage', () => {
  it('has no axe violations when the list is loaded', async () => {
    mockApi([PUMP, VALVE]);
    const { container } = await renderPage();
    await screen.findByRole('row', { name: /^Pump/ });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('lists asset types with their category and a link to the matching assets', async () => {
    mockApi([PUMP, VALVE]);
    await renderPage();

    const pump = await screen.findByRole('row', { name: /^Pump/ });
    expect(within(pump).getByText('Rotating equipment')).toBeInTheDocument();
    expect(
      within(pump).getByRole('link', { name: 'View assets of type Pump' }),
    ).toHaveAttribute('href', '/assets?assetTypeId=type-pump');

    const valve = screen.getByRole('row', { name: /^Valve/ });
    expect(within(valve).getByText('—')).toBeInTheDocument();
  });

  it('asks the API for name-sorted pages and re-sorts on request', async () => {
    const user = userEvent.setup();
    const queries: URLSearchParams[] = [];
    server.use(
      http.get('/asset-types', ({ request }) => {
        queries.push(new URL(request.url).searchParams);
        return paged([PUMP], request);
      }),
    );
    await renderPage();
    await screen.findByRole('row', { name: /^Pump/ });

    expect(queries[0].get('sortBy')).toBe('assetType.name');
    expect(queries[0].get('sortDir')).toBe('ASC');

    await user.selectOptions(screen.getByLabelText('Sort by name'), 'Z to A');
    await waitFor(() => expect(queries.at(-1)?.get('sortDir')).toBe('DESC'));
  });

  it('shows a loading state, not the empty state, while fetching', async () => {
    server.use(
      http.get('/asset-types', async ({ request }) => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return paged([PUMP], request);
      }),
    );
    await renderPage();

    expect(screen.queryByText('No asset types yet')).not.toBeInTheDocument();
    await screen.findByRole('row', { name: /^Pump/ });
  });

  it('shows an empty state with the next action for an ADMIN', async () => {
    mockApi([]);
    await renderPage(['ADMIN']);

    expect(await screen.findByText('No asset types yet')).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Add asset type' }),
    ).toHaveLength(2); // toolbar + empty-state action
  });

  it('shows the empty state without an action to a VIEWER', async () => {
    mockApi([]);
    await renderPage(['VIEWER']);

    expect(await screen.findByText('No asset types yet')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Add asset type' }),
    ).not.toBeInTheDocument();
  });

  it('shows an error with the server message and recovers on retry', async () => {
    const user = userEvent.setup();
    let failing = true;
    server.use(
      http.get('/asset-types', ({ request }) =>
        failing
          ? HttpResponse.json(
              { statusCode: 500, error: 'Internal Server Error', message: 'x' },
              { status: 500 },
            )
          : paged([PUMP], request),
      ),
    );
    await renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong on our side.',
    );

    failing = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('row', { name: /^Pump/ });
  });

  it.each([['ADMIN'], ['SUPERVISOR']])(
    'shows Add/Edit/Delete to a %s',
    async (role) => {
      mockApi([PUMP]);
      await renderPage([role]);

      await screen.findByRole('row', { name: /^Pump/ });
      expect(
        screen.getByRole('button', { name: 'Add asset type' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Edit Pump' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Delete Pump' }),
      ).toBeInTheDocument();
    },
  );

  it.each([['TECHNICIAN'], ['VIEWER']])(
    'hides every management control from a %s',
    async (role) => {
      mockApi([PUMP]);
      await renderPage([role]);

      await screen.findByRole('row', { name: /^Pump/ });
      expect(
        screen.queryByRole('button', { name: 'Add asset type' }),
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

  it('paginates through the server-side pages', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 25 }, (_, i) => ({
      id: `t-${i}`,
      name: `Type ${String(i).padStart(2, '0')}`,
      category: null,
    }));
    mockApi(many);
    await renderPage();

    await screen.findByRole('row', { name: /^Type 00/ });
    expect(screen.getByText('1–20 of 25')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('21–25 of 25')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /^Type 20/ })).toBeInTheDocument();
  });

  describe('create', () => {
    it('validates the name before calling the API', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi([PUMP]);
      await renderPage();
      await screen.findByRole('row', { name: /^Pump/ });

      await user.click(screen.getByRole('button', { name: 'Add asset type' }));
      const dialog = await screen.findByRole('dialog', {
        name: 'Add asset type',
      });
      await user.type(within(dialog).getByLabelText('Name'), '   ');
      await user.click(
        within(dialog).getByRole('button', { name: 'Add asset type' }),
      );

      expect(
        await within(dialog).findByText('Name is required'),
      ).toBeInTheDocument();
      expect(calls.post).toHaveLength(0);
    });

    it('creates a type, omitting an empty category, and shows it without a reload', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi([PUMP]);
      await renderPage();
      await screen.findByRole('row', { name: /^Pump/ });

      await user.click(screen.getByRole('button', { name: 'Add asset type' }));
      const dialog = await screen.findByRole('dialog', {
        name: 'Add asset type',
      });
      await user.type(within(dialog).getByLabelText('Name'), '  Compressor ');
      await user.click(
        within(dialog).getByRole('button', { name: 'Add asset type' }),
      );

      await screen.findByRole('row', { name: /^Compressor/ });
      expect(calls.post).toEqual([{ name: 'Compressor' }]);
      expect(screen.getByRole('status')).toHaveTextContent(
        'Compressor created.',
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('sends the category when one is given', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi([]);
      await renderPage();

      await user.click(
        (await screen.findAllByRole('button', { name: 'Add asset type' }))[0],
      );
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Name'), 'Fan');
      await user.type(within(dialog).getByLabelText('Category'), 'HVAC');
      await user.click(
        within(dialog).getByRole('button', { name: 'Add asset type' }),
      );

      await screen.findByRole('row', { name: /^Fan/ });
      expect(calls.post).toEqual([{ name: 'Fan', category: 'HVAC' }]);
    });

    it('shows a server validation message against its field and keeps the dialog open', async () => {
      const user = userEvent.setup();
      mockApi([PUMP]);
      server.use(
        http.post('/asset-types', () =>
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
      await renderPage();
      await screen.findByRole('row', { name: /^Pump/ });

      await user.click(screen.getByRole('button', { name: 'Add asset type' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Name'), 'Anything');
      await user.click(
        within(dialog).getByRole('button', { name: 'Add asset type' }),
      );

      expect(
        await within(dialog).findByText(
          'must be shorter than or equal to 255 characters',
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('explains a 403 instead of failing silently', async () => {
      const user = userEvent.setup();
      mockApi([PUMP]);
      server.use(
        http.post('/asset-types', () =>
          HttpResponse.json(
            { statusCode: 403, error: 'Forbidden', message: 'Forbidden' },
            { status: 403 },
          ),
        ),
      );
      await renderPage();
      await screen.findByRole('row', { name: /^Pump/ });

      await user.click(screen.getByRole('button', { name: 'Add asset type' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Name'), 'Anything');
      await user.click(
        within(dialog).getByRole('button', { name: 'Add asset type' }),
      );

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'You do not have permission to do this.',
      );
    });
  });

  describe('edit', () => {
    it('pre-fills the form, shows how many assets use the type, and links to them', async () => {
      const user = userEvent.setup();
      mockApi([PUMP], { 'type-pump': 3 });
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Edit Pump' }),
      );
      const dialog = await screen.findByRole('dialog', { name: 'Edit Pump' });
      expect(within(dialog).getByLabelText('Name')).toHaveValue('Pump');
      expect(within(dialog).getByLabelText('Category')).toHaveValue(
        'Rotating equipment',
      );
      expect(
        await within(dialog).findByText(/Used by 3 assets\./),
      ).toBeInTheDocument();
      expect(
        within(dialog).getByRole('link', { name: 'View assets' }),
      ).toHaveAttribute('href', '/assets?assetTypeId=type-pump');
    });

    it('says when no assets use the type yet', async () => {
      const user = userEvent.setup();
      mockApi([PUMP]);
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Edit Pump' }),
      );
      expect(
        await screen.findByText('No assets use this type yet.'),
      ).toBeInTheDocument();
    });

    it('sends only the changed fields', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi([PUMP]);
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Edit Pump' }),
      );
      const dialog = await screen.findByRole('dialog');
      const name = within(dialog).getByLabelText('Name');
      await user.clear(name);
      await user.type(name, 'Centrifugal pump');
      await user.click(
        within(dialog).getByRole('button', { name: 'Save changes' }),
      );

      await screen.findByRole('row', { name: /^Centrifugal pump/ });
      expect(calls.patch).toEqual([{ name: 'Centrifugal pump' }]);
      expect(screen.getByRole('status')).toHaveTextContent(
        'Centrifugal pump updated.',
      );
    });

    it('clears the category by sending null', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi([PUMP]);
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Edit Pump' }),
      );
      const dialog = await screen.findByRole('dialog');
      await user.clear(within(dialog).getByLabelText('Category'));
      await user.click(
        within(dialog).getByRole('button', { name: 'Save changes' }),
      );

      await waitFor(() => expect(calls.patch).toEqual([{ category: null }]));
      await waitFor(() =>
        expect(
          within(screen.getByRole('row', { name: /^Pump/ })).getByText('—'),
        ).toBeInTheDocument(),
      );
    });

    it('closes without calling the API when nothing changed', async () => {
      const user = userEvent.setup();
      const { calls } = mockApi([PUMP]);
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Edit Pump' }),
      );
      const dialog = await screen.findByRole('dialog');
      await user.click(
        within(dialog).getByRole('button', { name: 'Save changes' }),
      );

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(calls.patch).toHaveLength(0);
    });

    it('tells the user when the type was deleted by someone else', async () => {
      const user = userEvent.setup();
      mockApi([PUMP]);
      server.use(
        http.patch('/asset-types/:id', () =>
          HttpResponse.json(
            { statusCode: 404, error: 'Not Found', message: 'gone' },
            { status: 404 },
          ),
        ),
      );
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Edit Pump' }),
      );
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText('Name'), ' 2');
      await user.click(
        within(dialog).getByRole('button', { name: 'Save changes' }),
      );

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'This asset type no longer exists.',
      );
    });
  });

  describe('delete', () => {
    it('blocks deletion while assets use the type, and says how many', async () => {
      const user = userEvent.setup();
      let deleteCalled = false;
      mockApi([PUMP], { 'type-pump': 2 });
      server.use(
        http.delete('/asset-types/:id', () => {
          deleteCalled = true;
          return new HttpResponse(null, { status: 200 });
        }),
      );
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Delete Pump' }),
      );
      const dialog = await screen.findByRole('dialog', {
        name: 'Delete Pump?',
      });

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'This asset type cannot be deleted while 2 assets use it.',
      );
      expect(
        within(dialog).getByRole('link', { name: 'View assets' }),
      ).toHaveAttribute('href', '/assets?assetTypeId=type-pump');
      expect(
        within(dialog).getByRole('button', { name: 'Delete asset type' }),
      ).toBeDisabled();
      expect(deleteCalled).toBe(false);
    });

    it('asks the assets API about this type only', async () => {
      const user = userEvent.setup();
      let query: URLSearchParams | undefined;
      mockApi([PUMP]);
      server.use(
        http.get('/assets', ({ request }) => {
          query = new URL(request.url).searchParams;
          return assetsPage(0);
        }),
      );
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Delete Pump' }),
      );
      await waitFor(() => expect(query).toBeDefined());
      expect(query?.get('assetTypeId')).toBe('type-pump');
      expect(query?.get('limit')).toBe('1');
    });

    it('deletes an unused type and removes it from the list', async () => {
      const user = userEvent.setup();
      mockApi([PUMP, VALVE]);
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Delete Valve' }),
      );
      const dialog = await screen.findByRole('dialog');
      const confirm = within(dialog).getByRole('button', {
        name: 'Delete asset type',
      });
      await waitFor(() => expect(confirm).toBeEnabled());
      await user.click(confirm);

      await waitFor(() =>
        expect(screen.queryByRole('row', { name: /^Valve/ })).toBeNull(),
      );
      expect(screen.getByRole('status')).toHaveTextContent('Valve deleted.');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByRole('row', { name: /^Pump/ })).toBeInTheDocument();
    });

    it('shows the server refusal (409) when an asset appears after the check', async () => {
      const user = userEvent.setup();
      mockApi([PUMP]);
      server.use(
        http.delete('/asset-types/:id', () =>
          HttpResponse.json(
            {
              statusCode: 409,
              error: 'Conflict',
              message: 'This operation violates a related record constraint',
            },
            { status: 409 },
          ),
        ),
      );
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Delete Pump' }),
      );
      const dialog = await screen.findByRole('dialog');
      const confirm = within(dialog).getByRole('button', {
        name: 'Delete asset type',
      });
      await waitFor(() => expect(confirm).toBeEnabled());
      await user.click(confirm);

      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        'Assets still use this type, so it cannot be deleted.',
      );
      expect(screen.getByRole('row', { name: /^Pump/ })).toBeInTheDocument();
    });

    it('still lets the server decide when the usage check itself fails', async () => {
      const user = userEvent.setup();
      mockApi([PUMP]);
      server.use(
        http.get('/assets', () =>
          HttpResponse.json(
            { statusCode: 500, error: 'Internal Server Error', message: 'x' },
            { status: 500 },
          ),
        ),
      );
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Delete Pump' }),
      );
      expect(
        await screen.findByText(/Could not check which assets use this type/),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Delete asset type' }),
      ).toBeEnabled();
    });

    it('leaves the type alone when the user keeps it', async () => {
      const user = userEvent.setup();
      mockApi([PUMP]);
      await renderPage();

      await user.click(
        await screen.findByRole('button', { name: 'Delete Pump' }),
      );
      await user.click(
        await screen.findByRole('button', { name: 'Keep asset type' }),
      );

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(screen.getByRole('row', { name: /^Pump/ })).toBeInTheDocument();
    });
  });
});
