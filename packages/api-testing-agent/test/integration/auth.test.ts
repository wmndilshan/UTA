import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, readJson, type TestServerHandle } from '../helpers/testServer.js';
import { buildNetworkGuard } from '../../src/execution/networkGuard.js';
import { HttpClient, type HttpExecOptions } from '../../src/execution/httpClient.js';
import { createRedactor } from '../../src/domain/redaction.js';
import { createCredentialProvider, StaticCredentialSource } from '../../src/authentication/credentialProvider.js';
import { AuthManager, buildProfileMap } from '../../src/authentication/tokenLifecycle.js';
import type { AuthProfileConfig } from '../../src/domain/config.js';

let server: TestServerHandle;
let authManager: AuthManager;
let redactor: ReturnType<typeof createRedactor>;

const VALID_TOKEN = 'secret-bearer-token-123';
const SESSION_PASSWORD = 'correct-password-42';

beforeAll(async () => {
  server = await startTestServer((req, res, body) => {
    const path = (req.url ?? '/').split('?')[0] as string;
    if (path === '/auth/login') {
      const parsed = JSON.parse(body ?? '{}') as { username?: string; password?: string };
      if (parsed.username === 'ada' && parsed.password === SESSION_PASSWORD) {
        readJson(res, 200, { token: VALID_TOKEN, expiresIn: 3600 });
      } else {
        readJson(res, 401, { error: 'invalid credentials' });
      }
      return;
    }
    if (path === '/oauth/token') {
      const auth = req.headers['authorization'] ?? '';
      const params = new URLSearchParams(body ?? '');
      const isBodyStyle = params.get('client_id') === 'client-abc' && params.get('client_secret') === 'secret-xyz';
      const isBasicStyle = String(auth).startsWith('Basic ');
      if (params.get('grant_type') === 'client_credentials' && (isBodyStyle || isBasicStyle)) {
        readJson(res, 200, { access_token: VALID_TOKEN, token_type: 'Bearer', expires_in: 3600 });
      } else {
        readJson(res, 401, { error: 'invalid client' });
      }
      return;
    }
    if (path === '/auth/cookie-login') {
      const parsed = JSON.parse(body ?? '{}') as { username?: string; password?: string };
      if (parsed.username === 'ada' && parsed.password === SESSION_PASSWORD) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.setHeader('set-cookie', `sid=${VALID_TOKEN}; Path=/; HttpOnly`);
        res.end(JSON.stringify({ ok: true }));
      } else {
        readJson(res, 401, { error: 'invalid credentials' });
      }
      return;
    }
    if (path === '/secure') {
      if (req.headers['authorization'] === `Bearer ${VALID_TOKEN}`) {
        readJson(res, 200, { secure: true });
      } else if (req.headers['cookie'] === `sid=${VALID_TOKEN}`) {
        readJson(res, 200, { secure: 'cookie' });
      } else {
        readJson(res, 401, { error: 'unauthorized' });
      }
      return;
    }
    if (path === '/secure-key') {
      if (req.headers['x-api-key'] === VALID_TOKEN) {
        readJson(res, 200, { secure: true });
      } else {
        readJson(res, 401, { error: 'unauthorized' });
      }
      return;
    }
    if (path === '/secure-query') {
      if ((req.url ?? '').includes(`key=${VALID_TOKEN}`)) {
        readJson(res, 200, { secure: true });
      } else {
        readJson(res, 401, { error: 'unauthorized' });
      }
      return;
    }
    if (path === '/secure-basic') {
      const expected = `Basic ${Buffer.from(`ada:${SESSION_PASSWORD}`).toString('base64')}`;
      if (req.headers['authorization'] === expected) {
        readJson(res, 200, { secure: true });
      } else {
        readJson(res, 401, { error: 'unauthorized' });
      }
      return;
    }
    readJson(res, 404, { error: 'not found' });
  });

  redactor = createRedactor();
  const guard = buildNetworkGuard({ allowLoopback: true }, server.url);
  const http = new HttpClient(guard);
  const execOptions = (): HttpExecOptions => ({
    timeoutMs: 3000,
    maxResponseBytes: 1024 * 1024,
    redirectPolicy: 'manual-same-origin',
    maxRedirectHops: 2
  });
  const profiles: AuthProfileConfig[] = [
    { type: 'login', label: 'login', loginPath: '/auth/login', usernameEnv: 'TEST_USER', passwordEnv: 'TEST_PASS', tokenPath: 'token' },
    { type: 'bearer', label: 'bearer', tokenEnv: 'TEST_TOKEN' },
    { type: 'apiKey', label: 'apiKeyHeader', in: 'header', name: 'X-API-Key', valueEnv: 'TEST_TOKEN' },
    { type: 'apiKey', label: 'apiKeyQuery', in: 'query', name: 'key', valueEnv: 'TEST_TOKEN' },
    { type: 'basic', label: 'basic', usernameEnv: 'TEST_USER', passwordEnv: 'TEST_PASS' },
    {
      type: 'oauth2',
      label: 'oauth',
      flow: 'client_credentials',
      tokenUrl: '/oauth/token',
      clientIdEnv: 'TEST_CLIENT_ID',
      clientSecretEnv: 'TEST_CLIENT_SECRET',
      authStyle: 'body'
    },
    {
      type: 'oauth2',
      label: 'oauthBasic',
      flow: 'client_credentials',
      tokenUrl: '/oauth/token',
      clientIdEnv: 'TEST_CLIENT_ID',
      clientSecretEnv: 'TEST_CLIENT_SECRET',
      authStyle: 'basic-header'
    },
    { type: 'cookie', label: 'cookie', cookieName: 'sid', loginPath: '/auth/cookie-login', usernameEnv: 'TEST_USER', passwordEnv: 'TEST_PASS' }
  ];
  authManager = new AuthManager(
    buildProfileMap({ authProfiles: profiles }),
    createCredentialProvider(
      new StaticCredentialSource({
        TEST_TOKEN: VALID_TOKEN,
        TEST_USER: 'ada',
        TEST_PASS: SESSION_PASSWORD,
        TEST_CLIENT_ID: 'client-abc',
        TEST_CLIENT_SECRET: 'secret-xyz'
      })
    ),
    redactor,
    http,
    server.url,
    execOptions
  );
});

afterAll(async () => {
  await server.close();
});

async function authorizedGet(path: string, profile: string): Promise<number> {
  const guard = buildNetworkGuard({ allowLoopback: true }, server.url);
  const http = new HttpClient(guard);
  const auth = await authManager.apply(profile);
  const url = new URL(server.url + path);
  if (auth.query) {
    for (const [key, value] of Object.entries(auth.query)) {
      url.searchParams.set(key, String(value));
    }
  }
  const outcome = await http.request({ method: 'GET', url: url.toString(), headers: auth.headers }, {
    timeoutMs: 3000,
    maxResponseBytes: 1024 * 1024,
    redirectPolicy: 'manual-same-origin',
    maxRedirectHops: 2
  });
  return outcome.ok ? outcome.result.status : -1;
}

describe('authentication profiles', () => {
  it('login profile acquires a token and authenticates requests', async () => {
    expect(await authorizedGet('/secure', 'login')).toBe(200);
  });

  it('bearer, apiKey (header/query) and basic profiles authenticate', async () => {
    expect(await authorizedGet('/secure', 'bearer')).toBe(200);
    expect(await authorizedGet('/secure-key', 'apiKeyHeader')).toBe(200);
    expect(await authorizedGet('/secure-query', 'apiKeyQuery')).toBe(200);
    expect(await authorizedGet('/secure-basic', 'basic')).toBe(200);
  });

  it('oauth2 client credentials works with both auth styles', async () => {
    expect(await authorizedGet('/secure', 'oauth')).toBe(200);
    expect(await authorizedGet('/secure', 'oauthBasic')).toBe(200);
  });

  it('cookie profile captures Set-Cookie from a login request', async () => {
    expect(await authorizedGet('/secure', 'cookie')).toBe(200);
  });

  it('caches tokens and only re-acquires after invalidation', async () => {
    authManager.invalidate('oauth');
    const count = () => server.requests.filter((r) => (r.url ?? '').startsWith('/oauth/token')).length;
    const before = count();
    await authManager.apply('oauth'); // fresh acquisition
    await authManager.apply('oauth'); // cache hit
    expect(count()).toBe(before + 1);
    authManager.invalidate('oauth');
    await authManager.apply('oauth');
    expect(count()).toBe(before + 2);
  });

  it('registers resolved secrets with the redactor', async () => {
    await authManager.apply('bearer');
    expect(redactor.redactText(`Authorization: Bearer ${VALID_TOKEN}`)).not.toContain(VALID_TOKEN);
    await authManager.apply('login');
    const response = redactor.redactText(`token=${VALID_TOKEN}`);
    expect(response).not.toContain(VALID_TOKEN);
  });

  it('rejects unknown profiles with a structured error', async () => {
    await expect(authManager.apply('nope')).rejects.toThrow(/Unknown auth profile/);
  });

  it('missing credentials produce errors without leaking values', async () => {
    const guard = buildNetworkGuard({ allowLoopback: true }, server.url);
    const failing = new AuthManager(
      buildProfileMap({ auth: { type: 'bearer', tokenEnv: 'MISSING_TOKEN_ENV' } }),
      createCredentialProvider(new StaticCredentialSource({})),
      createRedactor(),
      new HttpClient(guard),
      server.url,
      () => ({ timeoutMs: 2000, maxResponseBytes: 1024, redirectPolicy: 'manual-same-origin', maxRedirectHops: 2 })
    );
    await expect(failing.apply('')).rejects.toThrow(/Credential 'MISSING_TOKEN_ENV' is not set/);
  });
});
