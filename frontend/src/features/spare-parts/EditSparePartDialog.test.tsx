import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import { EditSparePartDialog } from './EditSparePartDialog';
import type { SparePart } from './api';

const PART: SparePart = {
  id: 'part-1',
  sku: 'SKU-1',
  name: 'Bearing',
  quantityOnHand: 10,
  reorderThreshold: 5,
  unitCost: 12.5,
  isLowStock: false,
  isOutOfStock: false,
};

function renderDialog(onClose: () => void = () => {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const view = render(
    <QueryClientProvider client={queryClient}>
      <EditSparePartDialog open onClose={onClose} part={PART} />
    </QueryClientProvider>,
  );
  return { ...view, invalidate };
}

/** Captures PATCH bodies and replies with the part merged with the body. */
function mockPatchOk() {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.patch(`/spare-parts/${PART.id}`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json({ ...PART, ...body });
    }),
  );
  return bodies;
}

describe('EditSparePartDialog', () => {
  it('has no axe violations when open (17.1)', async () => {
    const { container } = renderDialog();
    await screen.findByRole('dialog');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('prefills the editable fields and offers no way to edit SKU or quantity', async () => {
    renderDialog();
    const dialog = await screen.findByRole('dialog', { name: 'Edit SKU-1' });

    expect(within(dialog).getByLabelText('Name')).toHaveValue('Bearing');
    expect(within(dialog).getByLabelText('Reorder threshold')).toHaveValue(5);
    expect(within(dialog).getByLabelText('Unit cost')).toHaveValue(12.5);

    expect(within(dialog).queryByLabelText('SKU')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByLabelText(/quantity/i),
    ).not.toBeInTheDocument();
    // Quantity is shown as read-only context, pointing at the right actions.
    expect(within(dialog).getByText(/10 on hand/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Restock or Adjust/)).toBeInTheDocument();
  });

  it('sends only the reorder threshold when only it changed, never the quantity', async () => {
    const user = userEvent.setup();
    const bodies = mockPatchOk();
    const onClose = vi.fn();
    const { invalidate } = renderDialog(onClose);
    const dialog = await screen.findByRole('dialog');

    const threshold = within(dialog).getByLabelText('Reorder threshold');
    await user.clear(threshold);
    await user.type(threshold, '20');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(bodies).toEqual([{ reorderThreshold: 20 }]);

    // Inventory data and notifications (the backend may resolve a LOW_STOCK
    // alert when the threshold changes) are both refreshed.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['spare-parts'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notifications'] });
  });

  it('sends name and unit cost when they change, and allows a threshold of 0', async () => {
    const user = userEvent.setup();
    const bodies = mockPatchOk();
    const onClose = vi.fn();
    renderDialog(onClose);
    const dialog = await screen.findByRole('dialog');

    const name = within(dialog).getByLabelText('Name');
    await user.clear(name);
    await user.type(name, '  Ball bearing 6205  ');
    const threshold = within(dialog).getByLabelText('Reorder threshold');
    await user.clear(threshold);
    await user.type(threshold, '0');
    const cost = within(dialog).getByLabelText('Unit cost');
    await user.clear(cost);
    await user.type(cost, '13.75');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(bodies).toEqual([
      { name: 'Ball bearing 6205', reorderThreshold: 0, unitCost: 13.75 },
    ]);
  });

  it('closes without a request when nothing changed', async () => {
    const user = userEvent.setup();
    const bodies = mockPatchOk();
    const onClose = vi.fn();
    const { invalidate } = renderDialog(onClose);
    const dialog = await screen.findByRole('dialog');

    // "12.50" is numerically the current cost, so it is not a change.
    const cost = within(dialog).getByLabelText('Unit cost');
    await user.clear(cost);
    await user.type(cost, '12.50');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(bodies).toEqual([]);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('validates fields client-side and does not call the API', async () => {
    const user = userEvent.setup();
    const bodies = mockPatchOk();
    const onClose = vi.fn();
    renderDialog(onClose);
    const dialog = await screen.findByRole('dialog');

    const name = within(dialog).getByLabelText('Name');
    await user.clear(name);
    const threshold = within(dialog).getByLabelText('Reorder threshold');
    await user.clear(threshold);
    await user.type(threshold, '2000000');
    const cost = within(dialog).getByLabelText('Unit cost');
    await user.clear(cost);
    await user.type(cost, '1.234');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(
      await within(dialog).findByText('Name is required'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('Reorder threshold must be 1,000,000 or fewer'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Unit cost must be a number with up to 2 decimal places',
      ),
    ).toBeInTheDocument();
    expect(name).toHaveFocus();
    expect(bodies).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('rejects a negative or fractional threshold', async () => {
    const user = userEvent.setup();
    renderDialog();
    const dialog = await screen.findByRole('dialog');

    const threshold = within(dialog).getByLabelText('Reorder threshold');
    await user.clear(threshold);
    await user.type(threshold, '-1');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );
    expect(
      await within(dialog).findByText(
        'Reorder threshold must be a whole number',
      ),
    ).toBeInTheDocument();

    await user.clear(threshold);
    await user.type(threshold, '2.5');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );
    expect(
      await within(dialog).findByText(
        'Reorder threshold must be a whole number',
      ),
    ).toBeInTheDocument();
  });

  it('shows a server validation error against its field and keeps the dialog open', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch(`/spare-parts/${PART.id}`, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: 'Bad Request',
            message: ['reorderThreshold must not be greater than 1000000'],
          },
          { status: 400 },
        ),
      ),
    );
    const onClose = vi.fn();
    const { invalidate } = renderDialog(onClose);
    const dialog = await screen.findByRole('dialog');

    const threshold = within(dialog).getByLabelText('Reorder threshold');
    await user.clear(threshold);
    await user.type(threshold, '20');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(
      await within(dialog).findByText('must not be greater than 1000000'),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('shows a permission error for a 403 and keeps the dialog open', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch(`/spare-parts/${PART.id}`, () =>
        HttpResponse.json(
          { statusCode: 403, message: 'Forbidden resource' },
          { status: 403 },
        ),
      ),
    );
    const onClose = vi.fn();
    renderDialog(onClose);
    const dialog = await screen.findByRole('dialog');

    const name = within(dialog).getByLabelText('Name');
    await user.type(name, ' v2');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'You do not have permission to do this.',
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a 404 (part deleted elsewhere) as a form error', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch(`/spare-parts/${PART.id}`, () =>
        HttpResponse.json(
          { statusCode: 404, message: `Spare part ${PART.id} not found` },
          { status: 404 },
        ),
      ),
    );
    renderDialog();
    const dialog = await screen.findByRole('dialog');

    await user.type(within(dialog).getByLabelText('Name'), ' v2');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      `Spare part ${PART.id} not found`,
    );
  });

  it('shows a generic error with the request ID for a server failure', async () => {
    const user = userEvent.setup();
    server.use(
      http.patch(`/spare-parts/${PART.id}`, () =>
        HttpResponse.json(
          { statusCode: 500, message: 'boom', requestId: 'req-123' },
          { status: 500 },
        ),
      ),
    );
    const onClose = vi.fn();
    renderDialog(onClose);
    const dialog = await screen.findByRole('dialog');

    await user.type(within(dialog).getByLabelText('Name'), ' v2');
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /req-123/,
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
