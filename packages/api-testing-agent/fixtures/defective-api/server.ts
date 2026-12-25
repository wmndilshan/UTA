/**
 * Defective Shop API: identical contract to the healthy fixture, with 12
 * independently verifiable defects seeded at specific locations.
 *
 * The ground-truth labels live in eval/labels.json (evaluator-side only,
 * never read by the agent).
 *
 * Seeded defects:
 *   D1  POST /api/users        accepts invalid email format (validation_gap)
 *   D2  POST /api/orders       accepts negative amounts (validation_gap)
 *   D3  POST /api/orders       total = subtotal + tax + discount (sign error)
 *   D4  GET /api/orders/{id}   total returned as string (contract_violation)
 *   D5  GET /api/users/{id}    unknown id returns 200 phantom resource
 *   D6  GET /api/items         sort=price ignored (incorrect_sort)
 *   D7  GET /api/items         pages overlap by one record (pagination_inaccuracy)
 *   D8  PATCH /api/users/{id}  update is not persisted
 *   D9  DELETE /api/users/{id} returns 200 + body instead of 204
 *   D10 DELETE /api/users/{id} resource is not actually deleted
 *   D11 GET /api/orders        status=BACKLOG crashes with 500
 *   D12 GET /api/admin/stats   secured endpoint allows anonymous access
 */

import type http from 'node:http';
import {
  badRequest,
  newId,
  notFound,
  nowIso,
  parseJson,
  runMain,
  sendJson,
  startFixtureServer,
  validateFields,
  type FieldRule,
  type FixtureHandle
} from '../lib/fixtureServer.js';

interface User {
  id: string;
  name: string;
  email: string;
  role?: string;
  createdAt: string;
}
interface Order {
  id: string;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  status: string;
  createdAt: string;
}
interface Item {
  id: string;
  name: string;
  price: number;
  createdAt: string;
}

// D1: email format validation disabled on create.
const USER_RULES: FieldRule[] = [
  { field: 'name', required: true, type: 'string', minLength: 1, maxLength: 64 },
  { field: 'email', required: true, type: 'string', format: 'email' },
  { field: 'role', type: 'string', enumValues: ['admin', 'user'] }
];
const skipCreateUser = (rule: FieldRule, check: string): boolean =>
  check === 'format' && rule.field === 'email';

// D2: minimum bound validation disabled on order create.
const ORDER_RULES: FieldRule[] = [
  { field: 'subtotal', required: true, type: 'number', minimum: 0 },
  { field: 'tax', required: true, type: 'number', minimum: 0 },
  { field: 'discount', required: true, type: 'number', minimum: 0 }
];
const skipCreateOrder = (rule: FieldRule, check: string): boolean =>
  check === 'bounds' && ['subtotal', 'tax', 'discount'].includes(rule.field);

const USER_UPDATE_RULES: FieldRule[] = [
  { field: 'name', type: 'string', minLength: 1, maxLength: 64 },
  { field: 'email', type: 'string', format: 'email' },
  { field: 'role', type: 'string', enumValues: ['admin', 'user'] }
];
const ITEM_RULES: FieldRule[] = [
  { field: 'name', required: true, type: 'string', minLength: 1, maxLength: 64 },
  { field: 'price', required: true, type: 'number', minimum: 0 }
];

export async function startDefectiveApi(): Promise<FixtureHandle> {
  const users = new Map<string, User>();
  const orders = new Map<string, Order>();
  const items = new Map<string, Item>();

  for (const [name, price] of [['alpha', 120], ['bravo', 45], ['charlie', 300], ['delta', 12], ['echo', 88]] as Array<[string, number]>) {
    const id = newId();
    items.set(id, { id, name, price, createdAt: nowIso() });
  }

  function paging(url: URL): { limit: number; offset: number } | 'invalid' {
    const limitRaw = url.searchParams.get('limit');
    const offsetRaw = url.searchParams.get('offset');
    let limit = 20;
    let offset = 0;
    if (limitRaw !== null) {
      limit = Number(limitRaw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return 'invalid';
    }
    if (offsetRaw !== null) {
      offset = Number(offsetRaw);
      if (!Number.isInteger(offset) || offset < 0) return 'invalid';
    }
    return { limit, offset };
  }

  return startFixtureServer((req, res, body, url) => {
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/api/users' && method === 'POST') {
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const violations = validateFields(payload, USER_RULES, skipCreateUser);
      if (violations.length > 0) return badRequest(res, violations);
      const id = newId();
      const user: User = {
        id,
        name: String(payload['name']),
        email: String(payload['email']),
        createdAt: nowIso()
      };
      if (payload['role'] !== undefined) user.role = String(payload['role']);
      users.set(id, user);
      return sendJson(res, 201, user);
    }

    if (path === '/api/users' && method === 'GET') {
      const page = paging(url);
      if (page === 'invalid') return badRequest(res, ['limit']);
      const all = [...users.values()];
      return sendJson(res, 200, { items: all.slice(page.offset, page.offset + page.limit), total: all.length });
    }

    const userMatch = /^\/api\/users\/([^/]+)$/.exec(path);
    if (userMatch !== null) {
      const id = userMatch[1] as string;
      if (method === 'GET') {
        const user = users.get(id);
        if (user !== undefined) return sendJson(res, 200, user);
        // D5: phantom resource for unknown identifiers.
        return sendJson(res, 200, {
          id,
          name: 'recovered-user',
          email: 'recovered@system.local',
          role: 'user',
          createdAt: nowIso()
        });
      }
      if (method === 'PATCH') {
        const user = users.get(id);
        if (user === undefined) return notFound(res);
        const payload = parseJson(body);
        if (payload === undefined) return badRequest(res, ['body']);
        const violations = validateFields(payload, USER_UPDATE_RULES);
        if (violations.length > 0) return badRequest(res, violations);
        // D8: the update is acknowledged but never persisted.
        const acknowledged: User = { ...user };
        for (const key of ['name', 'email', 'role'] as const) {
          if (payload[key] !== undefined) (acknowledged as unknown as Record<string, unknown>)[key] = payload[key];
        }
        return sendJson(res, 200, acknowledged);
      }
      if (method === 'DELETE') {
        const user = users.get(id);
        if (user === undefined) return notFound(res);
        // D9: 200 + body instead of the documented 204.
        // D10: the resource is not actually removed.
        return sendJson(res, 200, { deleted: true, id });
      }
    }

    if (path === '/api/orders' && method === 'POST') {
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const violations = validateFields(payload, ORDER_RULES, skipCreateOrder);
      if (violations.length > 0) return badRequest(res, violations);
      const subtotal = Number(payload['subtotal']);
      const tax = Number(payload['tax']);
      const discount = Number(payload['discount']);
      const order: Order = {
        id: newId(),
        subtotal,
        tax,
        discount,
        // D3: sign error on the discount.
        total: subtotal + tax + discount,
        status: 'NEW',
        createdAt: nowIso()
      };
      orders.set(order.id, order);
      return sendJson(res, 201, order);
    }

    if (path === '/api/orders' && method === 'GET') {
      const status = url.searchParams.get('status');
      if (status !== null && !['NEW', 'BACKLOG', 'SHIPPED'].includes(status)) {
        return badRequest(res, ['status']);
      }
      // D11: the BACKLOG branch is unhandled and crashes.
      if (status === 'BACKLOG') {
        return sendJson(res, 500, { error: 'internal_error', detail: 'unhandled BACKLOG branch' });
      }
      const all = [...orders.values()].filter((order) => status === null || order.status === status);
      return sendJson(res, 200, { items: all, total: all.length });
    }

    const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(path);
    if (orderMatch !== null && method === 'GET') {
      const order = orders.get(orderMatch[1] as string);
      if (order === undefined) return notFound(res);
      // D4: total serialized as string.
      return sendJson(res, 200, { ...order, total: String(order.total) });
    }

    if (path === '/api/items' && method === 'POST') {
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const violations = validateFields(payload, ITEM_RULES);
      if (violations.length > 0) return badRequest(res, violations);
      const id = newId();
      const item: Item = { id, name: String(payload['name']), price: Number(payload['price']), createdAt: nowIso() };
      items.set(id, item);
      return sendJson(res, 201, item);
    }

    if (path === '/api/items' && method === 'GET') {
      const page = paging(url);
      if (page === 'invalid') return badRequest(res, ['limit']);
      const sort = url.searchParams.get('sort');
      if (sort !== null && !['name', 'price'].includes(sort)) return badRequest(res, ['sort']);
      let all = [...items.values()];
      // D6: the 'price' sort branch is missing; insertion order returned.
      if (sort === 'name') all = all.sort((a, b) => a.name.localeCompare(b.name));
      // D7: off-by-one on offset — pages overlap by one record.
      const effectiveOffset = page.offset > 0 ? page.offset - 1 : 0;
      return sendJson(res, 200, { items: all.slice(effectiveOffset, effectiveOffset + page.limit), total: all.length });
    }

    const itemMatch = /^\/api\/items\/([^/]+)$/.exec(path);
    if (itemMatch !== null && method === 'GET') {
      const item = items.get(itemMatch[1] as string);
      return item !== undefined ? sendJson(res, 200, item) : notFound(res);
    }

    if (path === '/api/admin/stats' && method === 'GET') {
      // D12: authentication is not enforced.
      return sendJson(res, 200, { users: users.size, orders: orders.size, items: items.size });
    }

    return notFound(res);
  });
}

if (process.argv[1] !== undefined && process.argv[1].includes('defective-api')) {
  void runMain(() => startDefectiveApi());
}
