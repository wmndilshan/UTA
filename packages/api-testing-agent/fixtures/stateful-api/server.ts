/**
 * Stateful Payments API: realistic dependent workflows (registration,
 * login, accounts, transactions with idempotency and balance invariants).
 * Healthy implementation — used to exercise the workflow engine.
 */

import type http from 'node:http';
import { createHash } from 'node:crypto';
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

interface RegisteredUser {
  id: string;
  username: string;
  passwordHash: string;
}
interface Account {
  id: string;
  ownerId: string;
  balance: number;
  currency: string;
  createdAt: string;
}
interface Transaction {
  id: string;
  accountId: string;
  type: 'credit' | 'debit';
  amount: number;
  createdAt: string;
  idempotencyKey?: string;
}

const REGISTER_RULES: FieldRule[] = [
  { field: 'username', required: true, type: 'string', minLength: 3, maxLength: 32 },
  { field: 'password', required: true, type: 'string', minLength: 6, maxLength: 64 }
];
const ACCOUNT_RULES: FieldRule[] = [
  { field: 'currency', required: true, type: 'string', enumValues: ['USD', 'EUR'] }
];
const TRANSACTION_RULES: FieldRule[] = [
  { field: 'type', required: true, type: 'string', enumValues: ['credit', 'debit'] },
  { field: 'amount', required: true, type: 'number', minimum: 1 }
];

function hashPassword(password: string): string {
  return createHash('sha256').update(password).digest('hex');
}

export async function startStatefulApi(): Promise<FixtureHandle> {
  const users = new Map<string, RegisteredUser>();
  const accounts = new Map<string, Account>();
  const transactions = new Map<string, Transaction>();
  const idempotencyIndex = new Map<string, string>(); // key -> transactionId
  const tokens = new Map<string, string>(); // token -> userId

  // Seeded demo user documented in the fixture README.
  const demoId = newId();
  users.set('demo', { id: demoId, username: 'demo', passwordHash: hashPassword('demo-password-123') });

  function authenticate(req: http.IncomingMessage): string | undefined {
    const auth = req.headers['authorization'];
    if (auth === undefined) return undefined;
    const match = /^Bearer (.+)$/.exec(String(auth));
    if (match === null) return undefined;
    return tokens.get(match[1] as string);
  }

  return startFixtureServer((req, res, body, url) => {
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/api/register' && method === 'POST') {
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const violations = validateFields(payload, REGISTER_RULES);
      if (violations.length > 0) return badRequest(res, violations);
      const username = String(payload['username']);
      if (users.has(username)) {
        return sendJson(res, 409, { error: 'username_taken' });
      }
      const id = newId();
      users.set(username, { id, username, passwordHash: hashPassword(String(payload['password'])) });
      return sendJson(res, 201, { userId: id, username });
    }

    if (path === '/auth/login' && method === 'POST') {
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const user = users.get(String(payload['username'] ?? ''));
      if (user === undefined || user.passwordHash !== hashPassword(String(payload['password'] ?? ''))) {
        return unauthorized(res);
      }
      const token = `tok-${newId()}`;
      tokens.set(token, user.id);
      return sendJson(res, 200, { token, expiresIn: 3600 });
    }

    if (path === '/api/accounts' && method === 'POST') {
      const userId = authenticate(req);
      if (userId === undefined) return unauthorized(res);
      const payload = parseJson(body);
      if (payload === undefined) return badRequest(res, ['body']);
      const violations = validateFields(payload, ACCOUNT_RULES);
      if (violations.length > 0) return badRequest(res, violations);
      const id = newId();
      const account: Account = { id, ownerId: userId, balance: 0, currency: String(payload['currency']), createdAt: nowIso() };
      accounts.set(id, account);
      return sendJson(res, 201, account);
    }

    const accountMatch = /^\/api\/accounts\/([^/]+)$/.exec(path);
    if (accountMatch !== null) {
      const id = accountMatch[1] as string;
      if (method === 'GET') {
        const userId = authenticate(req);
        if (userId === undefined) return unauthorized(res);
        const account = accounts.get(id);
        if (account === undefined) return notFound(res);
        return sendJson(res, 200, account);
      }
    }

    const txMatch = /^\/api\/accounts\/([^/]+)\/transactions$/.exec(path);
    if (txMatch !== null) {
      const accountId = txMatch[1] as string;
      if (method === 'POST') {
        const userId = authenticate(req);
        if (userId === undefined) return unauthorized(res);
        const account = accounts.get(accountId);
        if (account === undefined) return notFound(res);
        const payload = parseJson(body);
        if (payload === undefined) return badRequest(res, ['body']);
        const violations = validateFields(payload, TRANSACTION_RULES);
        if (violations.length > 0) return badRequest(res, violations);
        const type = String(payload['type']) as 'credit' | 'debit';
        const amount = Number(payload['amount']);
        if (type === 'debit' && amount > account.balance) {
          return sendJson(res, 422, { error: 'insufficient_funds' });
        }
        const idempotencyKey = req.headers['idempotency-key'] !== undefined ? String(req.headers['idempotency-key']) : undefined;
        if (idempotencyKey !== undefined) {
          const existingId = idempotencyIndex.get(`${accountId}:${idempotencyKey}`);
          if (existingId !== undefined) {
            const existing = transactions.get(existingId);
            if (existing !== undefined) {
              return sendJson(res, 200, { ...existing, balance: account.balance });
            }
          }
        }
        const tx: Transaction = { id: newId(), accountId, type, amount, createdAt: nowIso(), idempotencyKey };
        account.balance = type === 'credit' ? account.balance + amount : account.balance - amount;
        transactions.set(tx.id, tx);
        if (idempotencyKey !== undefined) {
          idempotencyIndex.set(`${accountId}:${idempotencyKey}`, tx.id);
        }
        return sendJson(res, 201, { ...tx, balance: account.balance });
      }
      if (method === 'GET') {
        const userId = authenticate(req);
        if (userId === undefined) return unauthorized(res);
        const account = accounts.get(accountId);
        if (account === undefined) return notFound(res);
        const limitRaw = url.searchParams.get('limit');
        const offsetRaw = url.searchParams.get('offset');
        let limit = 20;
        let offset = 0;
        if (limitRaw !== null) {
          limit = Number(limitRaw);
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) return badRequest(res, ['limit']);
        }
        if (offsetRaw !== null) {
          offset = Number(offsetRaw);
          if (!Number.isInteger(offset) || offset < 0) return badRequest(res, ['offset']);
        }
        const all = [...transactions.values()].filter((tx) => tx.accountId === accountId);
        return sendJson(res, 200, {
          items: all.slice(offset, offset + limit).map((tx) => ({ ...tx, idempotencyKey: undefined })),
          total: all.length
        });
      }
    }

    return notFound(res);
  });
}

if (process.argv[1] !== undefined && process.argv[1].includes('stateful-api')) {
  void runMain(() => startStatefulApi());
}
