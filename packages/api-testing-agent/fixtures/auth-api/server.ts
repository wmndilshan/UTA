/**
 * Auth API: bearer tokens with roles (user/admin), used to exercise the
 * authentication engine and authorization contract checks.
 *
 * Evaluation credentials (documented here, referenced via env vars):
 *   user:  qa-user / qa-user-password
 *   admin: qa-admin / qa-admin-password
 */

import { newId, notFound, nowIso, parseJson, runMain, sendJson, startFixtureServer, unauthorized, forbidden, type FixtureHandle } from '../lib/fixtureServer.js';

interface Credential {
  userId: string;
  username: string;
  password: string;
  role: 'user' | 'admin';
}

const CREDENTIALS: Credential[] = [
  { userId: newId(), username: 'qa-user', password: 'qa-user-password', role: 'user' },
  { userId: newId(), username: 'qa-admin', password: 'qa-admin-password', role: 'admin' }
];

export async function startAuthApi(): Promise<FixtureHandle> {
  const tokens = new Map<string, Credential>(); // token -> credential

  function authenticate(req: { headers: Record<string, string | string[] | undefined> }): Credential | undefined {
    const auth = req.headers['authorization'];
    if (auth === undefined) return undefined;
    const match = /^Bearer (.+)$/.exec(String(auth));
    if (match === null) return undefined;
    return tokens.get(match[1] as string);
  }

  return startFixtureServer((req, res, body) => {
    const url = new URL(req.url ?? '/', 'http://fixture.local');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/auth/login' && method === 'POST') {
      const payload = parseJson(body);
      const username = String(payload?.['username'] ?? '');
      const password = String(payload?.['password'] ?? '');
      const credential = CREDENTIALS.find((c) => c.username === username && c.password === password);
      if (credential === undefined) return unauthorized(res);
      const token = `tok-${newId()}`;
      tokens.set(token, credential);
      return sendJson(res, 200, { token, role: credential.role, expiresIn: 3600 });
    }

    if (path === '/api/public' && method === 'GET') {
      return sendJson(res, 200, { message: 'public', at: nowIso() });
    }

    if (path === '/api/profile' && method === 'GET') {
      const credential = authenticate(req);
      if (credential === undefined) return unauthorized(res);
      return sendJson(res, 200, { userId: credential.userId, username: credential.username, role: credential.role });
    }

    if (path === '/api/admin/users' && method === 'GET') {
      const credential = authenticate(req);
      if (credential === undefined) return unauthorized(res);
      if (credential.role !== 'admin') return forbidden(res);
      return sendJson(res, 200, CREDENTIALS.map((c) => ({ userId: c.userId, username: c.username, role: c.role })));
    }

    return notFound(res);
  });
}

if (process.argv[1] !== undefined && process.argv[1].includes('auth-api')) {
  void runMain(() => startAuthApi());
}
