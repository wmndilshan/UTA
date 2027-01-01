import { afterEach, describe, expect, it } from 'vitest';
import { createApiTestingAgent } from '../../src/agent/apiTestingAgent.js';
import { readJson, startTestServer, type TestServerHandle } from '../helpers/testServer.js';

const ok = { description: 'ok', content: { 'application/json': { schema: { type: 'object' } } } };
const SPEC = {
  openapi: '3.0.0',
  info: { title: 'Shop', version: '1' },
  paths: {
    '/offers': {
      get: {
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', maximum: 50 } },
          { name: 'bank', in: 'query', schema: { type: 'string' } }
        ],
        responses: { 200: ok, 400: { description: 'bad' } }
      }
    },
    '/offers/{id}': {
      get: {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: ok, 404: { description: 'missing' } }
      }
    }
  }
};

let server: TestServerHandle | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const run = (baseUrl: string) =>
  createApiTestingAgent({ target: { baseUrl, environment: 'test', mode: 'read-only' }, network: { allowLoopback: true }, persistRuns: false }).run(
    { discovery: { specificationInline: SPEC } },
    { budgets: { maxRequests: 200 } }
  );

/** `broken` is listed but does not open; a text limit crashes the listing. */
const startShop = (broken: string | undefined) =>
  startTestServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const limit = url.searchParams.get('limit');
    if (url.pathname === '/offers') {
      if (broken !== undefined && limit !== null && !/^-?\d+$/.test(limit)) return readJson(res, 500, { error: 'boom' });
      if (limit !== null && !(Number.isInteger(Number(limit)) && limit !== '' && Number(limit) <= 50)) return readJson(res, 400, { error: 'limit' });
      // A generated filter matches nothing, as on a real API.
      return readJson(res, 200, { items: url.searchParams.has('bank') ? [] : [{ id: 'a1' }, { id: 'b2' }] });
    }
    const id = url.pathname.split('/').pop();
    return id !== broken && ['a1', 'b2'].includes(id ?? '') ? readJson(res, 200, { id }) : readJson(res, 404, { error: 'missing' });
  });

describe('read-only record details', () => {
  it('opens records the listing returned, without any mutation', async () => {
    server = await startShop(undefined);
    const result = await run(server.url);
    expect(result.findings).toEqual([]);
    expect(server.requests.map((r) => r.url)).toEqual(expect.arrayContaining(['/offers/a1', '/offers/b2']));
    expect(result.coverage.find((c) => c.path === '/offers/{id}')?.statusesSeen).toEqual(expect.arrayContaining([200, 404]));
    expect(server.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('reports a listed record that does not open, and says what was sent for a crash', async () => {
    server = await startShop('b2');
    const { findings } = await run(server.url);
    const summaries = findings.map((f) => `${f.classification} ${f.summary}`);
    expect(summaries).toContain('CONFIRMED GET /offers/{id} answered 404 for a record its own listing returned');
    expect(summaries.some((s) => /^CONFIRMED GET \/offers answered 500 to an invalid query\.limit = ".*" \(type\); expected a 4xx rejection$/.test(s))).toBe(true);
  });
});

it('stops early and says so when nothing answers', async () => {
  const closed = await startTestServer(() => undefined);
  await closed.close();
  const result = await run(closed.url);
  expect(result.status).toBe('incomplete');
  expect(result.reason).toContain('unreachable');
  expect(result.counters.testsExecuted).toBe(3);
  expect(result.findings).toEqual([]);
});
