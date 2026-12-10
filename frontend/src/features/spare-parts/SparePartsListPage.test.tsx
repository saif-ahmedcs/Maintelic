import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { signIn, signOut } from '../../lib/auth/session';
import SparePartsListPage from './SparePartsListPage';
import type { SparePart } from './api';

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

function SparePartDetailProbe() {
  const { id } = useParams<{ id: string }>();
  return <p>Spare part detail route: {id}</p>;
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/app/spare-parts']}>
        <Routes>
          <Route path="/app/spare-parts" element={<SparePartsListPage />} />
          <Route path="/spare-parts/:id" element={<SparePartDetailProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function makePart(overrides: Partial<SparePart>): SparePart {
  return {
    id: 'sp-1',
    sku: 'SKU-1',
    name: 'Part',
    quantityOnHand: 10,
    reorderThreshold: 5,
    unitCost: 1,
    isLowStock: false,
    isOutOfStock: false,
    ...overrides,
  };
}

describe('SparePartsListPage', () => {
  it('has no axe violations when the list is loaded (17.1)', async () => {
    mockSession(['VIEWER']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    server.use(
      http.get('/spare-parts', () =>
        HttpResponse.json({
          data: [makePart({})],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    const { container } = renderPage();
    await screen.findByRole('row', { name: /SKU-1/ }, { timeout: 5000 });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('shows LOW STOCK exactly when the server marks isLowStock, including at the quantity === threshold boundary, and OUT takes priority at zero', async () => {
    mockSession(['VIEWER']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    const atThreshold = makePart({
      id: 'sp-at-threshold',
      sku: 'AT-THRESHOLD',
      quantityOnHand: 10,
      reorderThreshold: 10,
      isLowStock: true,
      isOutOfStock: false,
    });
    const aboveThreshold = makePart({
      id: 'sp-above-threshold',
      sku: 'ABOVE-THRESHOLD',
      quantityOnHand: 11,
      reorderThreshold: 10,
      isLowStock: false,
      isOutOfStock: false,
    });
    const zeroStock = makePart({
      id: 'sp-zero',
      sku: 'ZERO-STOCK',
      quantityOnHand: 0,
      reorderThreshold: 5,
      isLowStock: true,
      isOutOfStock: true,
    });

    server.use(
      http.get('/spare-parts', () =>
        HttpResponse.json({
          data: [atThreshold, aboveThreshold, zeroStock],
          meta: { page: 1, limit: 20, total: 3, totalPages: 1 },
        }),
      ),
    );

    renderPage();

    const thresholdRow = await screen.findByRole(
      'row',
      { name: /AT-THRESHOLD/ },
      { timeout: 5000 },
    );
    expect(within(thresholdRow).getByText('LOW STOCK')).toBeInTheDocument();

    const aboveRow = screen.getByRole('row', { name: /ABOVE-THRESHOLD/ });
    expect(within(aboveRow).queryByText('LOW STOCK')).not.toBeInTheDocument();
    expect(within(aboveRow).queryByText('OUT')).not.toBeInTheDocument();

    const zeroRow = screen.getByRole('row', { name: /ZERO-STOCK/ });
    expect(within(zeroRow).getByText('OUT')).toBeInTheDocument();
    expect(within(zeroRow).queryByText('LOW STOCK')).not.toBeInTheDocument();
  });

  it('displays the server-returned quantity after a restock, not a client-computed sum', async () => {
    const user = userEvent.setup();
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    let currentQuantity = 5;
    const partId = 'sp-restock';

    server.use(
      http.get('/spare-parts', () =>
        HttpResponse.json({
          data: [
            makePart({
              id: partId,
              sku: 'PUMP-SEAL',
              quantityOnHand: currentQuantity,
              reorderThreshold: 10,
              isLowStock: currentQuantity <= 10,
              isOutOfStock: currentQuantity === 0,
            }),
          ],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
      http.post(`/spare-parts/${partId}/restock`, () => {
        currentQuantity = 777;
        return HttpResponse.json({
          sparePart: makePart({
            id: partId,
            sku: 'PUMP-SEAL',
            quantityOnHand: currentQuantity,
            reorderThreshold: 10,
            isLowStock: false,
            isOutOfStock: false,
          }),
          transaction: {},
        });
      }),
    );

    renderPage();

    const row = await screen.findByRole(
      'row',
      { name: /PUMP-SEAL/ },
      { timeout: 5000 },
    );
    expect(within(row).getByText('5')).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: 'Restock' }));

    const dialog = screen.getByRole('dialog', { name: 'Restock PUMP-SEAL' });
    await user.type(within(dialog).getByLabelText('Quantity to add'), '50');
    await user.click(within(dialog).getByRole('button', { name: 'Restock' }));

    const updatedRow = await screen.findByRole(
      'row',
      { name: /PUMP-SEAL/ },
      { timeout: 5000 },
    );
    expect(within(updatedRow).getByText('777')).toBeInTheDocument();
    expect(within(updatedRow).queryByText('55')).not.toBeInTheDocument();
  });

  it.each([['VIEWER'], ['TECHNICIAN']])(
    'hides Edit for a %s (backend PATCH is ADMIN/SUPERVISOR only)',
    async (role) => {
      mockSession([role]);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });

      server.use(
        http.get('/spare-parts', () =>
          HttpResponse.json({
            data: [makePart({ sku: 'EDIT-RBAC' })],
            meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
          }),
        ),
      );

      renderPage();

      const row = await screen.findByRole(
        'row',
        { name: /EDIT-RBAC/ },
        { timeout: 5000 },
      );
      expect(
        within(row).queryByRole('button', { name: 'Edit' }),
      ).not.toBeInTheDocument();
    },
  );

  it.each([['ADMIN'], ['SUPERVISOR']])('offers Edit for a %s', async (role) => {
    mockSession([role]);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    server.use(
      http.get('/spare-parts', () =>
        HttpResponse.json({
          data: [makePart({ sku: 'EDIT-RBAC' })],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    renderPage();

    const row = await screen.findByRole(
      'row',
      { name: /EDIT-RBAC/ },
      { timeout: 5000 },
    );
    expect(within(row).getByRole('button', { name: 'Edit' })).toBeVisible();
  });

  it('edits the reorder threshold, keeps the quantity, and refreshes the list with the server values (including the low-stock tag)', async () => {
    const user = userEvent.setup();
    mockSession(['SUPERVISOR']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    const partId = 'sp-edit';
    let current = makePart({
      id: partId,
      sku: 'PUMP-SEAL',
      name: 'Pump seal',
      quantityOnHand: 8,
      reorderThreshold: 5,
      isLowStock: false,
    });
    const patchBodies: unknown[] = [];

    server.use(
      http.get('/spare-parts', () =>
        HttpResponse.json({
          data: [current],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
      http.patch(`/spare-parts/${partId}`, async ({ request }) => {
        const body = (await request.json()) as { reorderThreshold: number };
        patchBodies.push(body);
        current = {
          ...current,
          reorderThreshold: body.reorderThreshold,
          // The server derives this flag; the client must not compute it.
          isLowStock: current.quantityOnHand <= body.reorderThreshold,
        };
        return HttpResponse.json(current);
      }),
    );

    renderPage();

    const row = await screen.findByRole(
      'row',
      { name: /PUMP-SEAL/ },
      { timeout: 5000 },
    );
    expect(within(row).queryByText('LOW STOCK')).not.toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Edit PUMP-SEAL',
    });
    const threshold = within(dialog).getByLabelText('Reorder threshold');
    expect(threshold).toHaveValue(5);
    await user.clear(threshold);
    await user.type(threshold, '12');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(patchBodies).toEqual([{ reorderThreshold: 12 }]);

    const updatedRow = await screen.findByRole('row', { name: /PUMP-SEAL/ });
    await waitFor(() =>
      expect(within(updatedRow).getByText('12')).toBeInTheDocument(),
    );
    // Quantity is untouched and the tag follows the server's recomputation.
    expect(within(updatedRow).getByText('8')).toBeInTheDocument();
    expect(within(updatedRow).getByText('LOW STOCK')).toBeInTheDocument();
  });

  it.each([['VIEWER'], ['TECHNICIAN'], ['SUPERVISOR'], ['ADMIN']])(
    'navigates to the spare part detail page when a %s clicks a row',
    async (role) => {
      const user = userEvent.setup();
      mockSession([role]);
      await signIn({ accessToken: 'token', refreshToken: 'refresh' });

      server.use(
        http.get('/spare-parts', () =>
          HttpResponse.json({
            data: [
              makePart({ id: 'sp-42', sku: 'VALVE-42', name: 'Check valve' }),
            ],
            meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
          }),
        ),
      );

      renderPage();

      const row = await screen.findByRole(
        'row',
        { name: /VALVE-42/ },
        { timeout: 5000 },
      );
      await user.click(row);

      expect(
        await screen.findByText('Spare part detail route: sp-42'),
      ).toBeInTheDocument();
    },
  );

  it('opens action dialogs without navigating to the detail page', async () => {
    const user = userEvent.setup();
    mockSession(['ADMIN']);
    await signIn({ accessToken: 'token', refreshToken: 'refresh' });

    server.use(
      http.get('/spare-parts', () =>
        HttpResponse.json({
          data: [
            makePart({ id: 'sp-42', sku: 'VALVE-42', name: 'Check valve' }),
          ],
          meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
        }),
      ),
    );

    renderPage();

    const row = await screen.findByRole(
      'row',
      { name: /VALVE-42/ },
      { timeout: 5000 },
    );

    await user.click(within(row).getByRole('button', { name: 'Restock' }));
    expect(
      await screen.findByRole('dialog', { name: 'Restock VALVE-42' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Spare part detail route/),
    ).not.toBeInTheDocument();
  });
});
