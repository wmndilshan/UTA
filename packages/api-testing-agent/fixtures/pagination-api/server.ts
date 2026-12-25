/**
 * Pagination API: 50 pre-seeded items with cursor-style pagination
 * (OpenAPI 3.1 contract). Healthy implementation used to exercise the
 * cursor walker.
 */

import { badRequest, newId, notFound, nowIso, parseJson, runMain, sendJson, startFixtureServer, validateFields, type FieldRule, type FixtureHandle } from '../lib/fixtureServer.js';

interface Item {
  id: string;
  name: string;
  price: number;
  createdAt: string;
}

const ITEM_RULES: FieldRule[] = [
  { field: 'name', required: true, type: 'string', minLength: 1, maxLength: 64 },
  { field: 'price', required: true, type: 'number', minimum: 0 }
];

export async function startPaginationApi(): Promise<FixtureHandle> {
  const items: Item[] = [];
  for (let i = 0; i < 50; i++) {
    items.push({ id: newId(), name: `item-${String(i).padStart(3, '0')}`, price: (i % 17) + 1, createdAt: nowIso() });
  }

  return startFixtureServer((req, res, body, url) => {
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/api/items' && method === 'POST') {
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const violations = validateFields(payload, ITEM_RULES);
      if (violations.length > 0) return badRequest(res, violations);
      const item: Item = { id: newId(), name: String(payload['name']), price: Number(payload['price']), createdAt: nowIso() };
      items.push(item);
      return sendJson(res, 201, item);
    }

    if (path === '/api/items' && method === 'GET') {
      const limitRaw = url.searchParams.get('limit');
      const cursorRaw = url.searchParams.get('cursor');
      let limit = 10;
      if (limitRaw !== null) {
        limit = Number(limitRaw);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) return badRequest(res, ['limit']);
      }
      let offset = 0;
      if (cursorRaw !== null) {
        offset = Number(cursorRaw);
        if (!Number.isInteger(offset) || offset < 0 || offset > items.length) return badRequest(res, ['cursor']);
      }
      const page = items.slice(offset, offset + limit);
      const nextOffset = offset + page.length;
      const nextCursor = nextOffset < items.length ? String(nextOffset) : null;
      return sendJson(res, 200, { items: page, nextCursor, total: items.length });
    }

    const itemMatch = /^\/api\/items\/([^/]+)$/.exec(path);
    if (itemMatch !== null && method === 'GET') {
      const item = items.find((i) => i.id === (itemMatch[1] as string));
      return item !== undefined ? sendJson(res, 200, item) : notFound(res);
    }

    return notFound(res);
  });
}

if (process.argv[1] !== undefined && process.argv[1].includes('pagination-api')) {
  void runMain(() => startPaginationApi());
}
