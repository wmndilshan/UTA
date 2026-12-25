/**
 * Healthy Shop API: correct implementation of the documented contract.
 * This is the healthy control fixture — the agent must find ZERO confirmed
 * defects here.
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
  unauthorized,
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

const USER_RULES: FieldRule[] = [
  { field: 'name', required: true, type: 'string', minLength: 1, maxLength: 64 },
  { field: 'email', required: true, type: 'string', format: 'email' },
  { field: 'role', type: 'string', enumValues: ['admin', 'user'] }
];
const USER_UPDATE_RULES: FieldRule[] = [
  { field: 'name', type: 'string', minLength: 1, maxLength: 64 },
  { field: 'email', type: 'string', format: 'email' },
  { field: 'role', type: 'string', enumValues: ['admin', 'user'] }
];
const ORDER_RULES: FieldRule[] = [
  { field: 'subtotal', required: true, type: 'number', minimum: 0 },
  { field: 'tax', required: true, type: 'number', minimum: 0 },
  { field: 'discount', required: true, type: 'number', minimum: 0 }
];
const ITEM_RULES: FieldRule[] = [
  { field: 'name', required: true, type: 'string', minLength: 1, maxLength: 64 },
  { field: 'price', required: true, type: 'number', minimum: 0 }
];

export async function startHealthyApi(): Promise<FixtureHandle> {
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
      const violations = validateFields(payload, USER_RULES);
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
      return sendJson(res, 200, {
        items: all.slice(page.offset, page.offset + page.limit),
        total: all.length
      });
    }

    const userMatch = /^\/api\/users\/([^/]+)$/.exec(path);
    if (userMatch !== null) {
      const id = userMatch[1] as string;
      if (method === 'GET') {
        const user = users.get(id);
        return user !== undefined ? sendJson(res, 200, user) : notFound(res);
      }
      if (method === 'PATCH') {
        const user = users.get(id);
        if (user === undefined) return notFound(res);
        const payload = parseJson(body);
        if (payload === undefined) return badRequest(res, ['body']);
        const violations = validateFields(payload, USER_UPDATE_RULES);
        if (violations.length > 0) return badRequest(res, violations);
        const updated: User = { ...user };
        for (const key of ['name', 'email', 'role'] as const) {
          if (payload[key] !== undefined) (updated as unknown as Record<string, unknown>)[key] = payload[key];
        }
        users.set(id, updated);
        return sendJson(res, 200, updated);
      }
      if (method === 'DELETE') {
        if (!users.delete(id)) return notFound(res);
        res.statusCode = 204;
        res.end();
        return;
      }
    }

    if (path === '/api/orders' && method === 'POST') {
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const violations = validateFields(payload, ORDER_RULES);
      if (violations.length > 0) return badRequest(res, violations);
      const subtotal = Number(payload['subtotal']);
      const tax = Number(payload['tax']);
      const discount = Number(payload['discount']);
      const order: Order = {
        id: newId(),
        subtotal,
        tax,
        discount,
        total: subtotal + tax - discount,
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
      const all = [...orders.values()].filter((order) => status === null || order.status === status);
      return sendJson(res, 200, { items: all, total: all.length });
    }

    const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(path);
    if (orderMatch !== null && method === 'GET') {
      const order = orders.get(orderMatch[1] as string);
      return order !== undefined ? sendJson(res, 200, order) : notFound(res);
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
      if (sort === 'name') all = all.sort((a, b) => a.name.localeCompare(b.name));
      if (sort === 'price') all = all.sort((a, b) => a.price - b.price);
      return sendJson(res, 200, { items: all.slice(page.offset, page.offset + page.limit), total: all.length });
    }

    const itemMatch = /^\/api\/items\/([^/]+)$/.exec(path);
    if (itemMatch !== null && method === 'GET') {
      const item = items.get(itemMatch[1] as string);
      return item !== undefined ? sendJson(res, 200, item) : notFound(res);
    }

    if (path === '/api/admin/stats' && method === 'GET') {
      const auth = req.headers['authorization'];
      if (auth === undefined || !String(auth).startsWith('Bearer ')) return unauthorized(res);
      return sendJson(res, 200, { users: users.size, orders: orders.size, items: items.size });
    }

    return notFound(res);
  });
}

if (process.argv[1] !== undefined && process.argv[1].includes('healthy-api')) {
  void runMain(() => startHealthyApi());
}
