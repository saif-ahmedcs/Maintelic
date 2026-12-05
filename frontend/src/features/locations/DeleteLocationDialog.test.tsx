import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { axe } from 'jest-axe';
import { HttpResponse, http } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../test/msw/server';
import type { Location } from './api';
import { DeleteLocationDialog } from './DeleteLocationDialog';

const LOCATION: Location = {
  id: 'bay',
  plantId: 'plant-a',
  name: 'Bay 2',
  parentLocationId: null,
};

function assetsPage(total: number) {
  return HttpResponse.json({
    data: [],
    meta: { page: 1, limit: 1, total, totalPages: total },
  });
}

function renderDialog(subLocationCount = 0) {
  const onClose = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <DeleteLocationDialog
        open
        onClose={onClose}
        location={LOCATION}
        subLocationCount={subLocationCount}
      />
    </QueryClientProvider>,
  );
  return { onClose };
}

describe('DeleteLocationDialog', () => {
  it('has no axe violations when open (17.1)', async () => {
    server.use(http.get('/assets', () => assetsPage(0)));
    renderDialog();
    const dialog = await screen.findByRole('dialog');
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it('asks the assets API about this location only', async () => {
    let query: URLSearchParams | undefined;
    server.use(
      http.get('/assets', ({ request }) => {
        query = new URL(request.url).searchParams;
        return assetsPage(0);
      }),
    );
    renderDialog();

    await vi.waitFor(() => expect(query).toBeDefined());
    expect(query?.get('locationId')).toBe('bay');
  });

  it('deletes a location that has no sub-locations or assets', async () => {
    const user = userEvent.setup();
    let deleted = false;
    server.use(
      http.get('/assets', () => assetsPage(0)),
      http.delete('/locations/bay', () => {
        deleted = true;
        // The real backend answers 200 with an empty body, not 204.
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const { onClose } = renderDialog();

    const confirm = screen.getByRole('button', { name: 'Delete location' });
    await vi.waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(deleted).toBe(true);
  });

  it('blocks deletion while sub-locations exist, without calling DELETE', async () => {
    const user = userEvent.setup();
    let deleted = false;
    server.use(
      http.get('/assets', () => assetsPage(0)),
      http.delete('/locations/bay', () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderDialog(2);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '2 sub-locations',
    );
    const confirm = screen.getByRole('button', { name: 'Delete location' });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(deleted).toBe(false);
  });

  it('blocks deletion while assets are assigned and says how many', async () => {
    server.use(http.get('/assets', () => assetsPage(3)));
    renderDialog();

    expect(await screen.findByRole('alert')).toHaveTextContent('3 assets');
    expect(
      screen.getByRole('button', { name: 'Delete location' }),
    ).toBeDisabled();
  });

  it('combines both blockers in one message once the asset count arrives', async () => {
    server.use(http.get('/assets', () => assetsPage(1)));
    renderDialog(1);

    await vi.waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '1 sub-location and 1 asset',
      ),
    );
  });

  it('stays disabled while the asset check is still running', () => {
    server.use(
      http.get('/assets', async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return assetsPage(0);
      }),
    );
    renderDialog();

    expect(
      screen.getByRole('button', { name: 'Delete location' }),
    ).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Checking');
  });

  it('does not trust a failed check: the server decides, and its 409 is explained', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/assets', () => new HttpResponse(null, { status: 500 })),
      http.delete('/locations/bay', () =>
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
    const { onClose } = renderDialog();

    const confirm = screen.getByRole('button', { name: 'Delete location' });
    await vi.waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'still has sub-locations or assets',
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('reports a location that was already deleted elsewhere', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('/assets', () => assetsPage(0)),
      http.delete('/locations/bay', () =>
        HttpResponse.json(
          {
            statusCode: 404,
            error: 'Not Found',
            message: 'Location bay not found',
          },
          { status: 404 },
        ),
      ),
    );
    renderDialog();

    const confirm = screen.getByRole('button', { name: 'Delete location' });
    await vi.waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'no longer exists',
    );
  });
});
