import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../test/msw/server';
import { listAllAssets, type Asset } from './api';

function makeAsset(n: number): Asset {
  return {
    id: `asset-${n}`,
    assetTypeId: 'type-1',
    locationId: 'location-1',
    tag: `TAG-${String(n).padStart(3, '0')}`,
    manufacturer: null,
    model: null,
    criticality: 'MEDIUM',
    status: 'OPERATIONAL',
    installedAt: null,
  };
}

describe('listAllAssets', () => {
  it('walks every page so assets beyond the first 100 are returned', async () => {
    const total = 250;
    const everything = Array.from({ length: total }, (_, i) =>
      makeAsset(i + 1),
    );
    const requestedPages: number[] = [];
    let seenQuery: URLSearchParams | undefined;

    server.use(
      http.get('/assets', ({ request }) => {
        const url = new URL(request.url);
        seenQuery ??= url.searchParams;
        const page = Number(url.searchParams.get('page') ?? 1);
        const limit = Number(url.searchParams.get('limit') ?? 20);
        requestedPages.push(page);
        return HttpResponse.json({
          data: everything.slice((page - 1) * limit, page * limit),
          meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
        });
      }),
    );

    const result = await listAllAssets();

    expect(result).toHaveLength(total);
    expect(result[100]?.id).toBe('asset-101');
    expect(result[total - 1]?.id).toBe('asset-250');
    expect(requestedPages).toEqual([1, 2, 3]);
    expect(seenQuery?.get('limit')).toBe('100');
    expect(seenQuery?.get('sortBy')).toBe('asset.tag');
    expect(seenQuery?.get('sortDir')).toBe('ASC');
  });

  it('makes a single request when everything fits on one page', async () => {
    let calls = 0;
    server.use(
      http.get('/assets', () => {
        calls += 1;
        return HttpResponse.json({
          data: [makeAsset(1)],
          meta: { page: 1, limit: 100, total: 1, totalPages: 1 },
        });
      }),
    );

    expect(await listAllAssets()).toHaveLength(1);
    expect(calls).toBe(1);
  });
});
