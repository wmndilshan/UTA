import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServerHandle } from '../helpers/testServer.js';
import { buildNetworkGuard } from '../../src/execution/networkGuard.js';
import { createApiTestingAgent } from '../../src/index.js';
import { HttpClient, classifyTransportError } from '../../src/execution/httpClient.js';
import { RateLimiter } from '../../src/execution/rateLimiter.js';
import { ConcurrencyPool, sendWithRetry } from '../../src/execution/scheduler.js';
import { DEFAULT_RETRY_POLICY, shouldRetry, parseRetryAfter, jitter } from '../../src/execution/retryPolicy.js';
import { createRng } from '../../src/generation/rng.js';

let server: TestServerHandle;

beforeAll(async () => {
  server = await startTestServer((req, res, body) => {
    const path = (req.url ?? '/').split('?')[0] as string;
    switch (path) {
      case '/hello':
        if (req.method === 'HEAD') {
          res.statusCode = 200;
          res.setHeader('x-method', 'HEAD');
          res.end();
          return;
        }
        if (req.method === 'OPTIONS') {
          res.statusCode = 204;
          res.setHeader('allow', 'GET, HEAD, OPTIONS');
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ hello: 'world' }));
        return;
      case '/echo':
        res.statusCode = 200;
        res.setHeader('content-type', req.headers['content-type'] ?? 'application/json');
        res.end(
          JSON.stringify({
            method: req.method,
            body: body ?? null,
            contentType: req.headers['content-type'] ?? null
          })
        );
        return;
      case '/slow': {
        const wait = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('ms') ?? '200');
        setTimeout(() => {
          res.statusCode = 200;
          res.end('{}');
        }, wait);
        return;
      }
      case '/redirect':
        res.statusCode = 302;
        res.setHeader('location', '/hello');
        res.end();
        return;
      case '/redirect-post':
        res.statusCode = 307;
        res.setHeader('location', '/echo');
        res.end();
        return;
      case '/redirect-loop':
        res.statusCode = 302;
        res.setHeader('location', '/redirect-loop');
        res.end();
        return;
      case '/redirect-private': {
        res.statusCode = 302;
        res.setHeader('location', `http://10.99.0.1:8080/blocked`);
        res.end();
        return;
      }
      case '/big': {
        const bytes = Number(new URL(req.url ?? '/', 'http://x').searchParams.get('bytes') ?? '1000');
        res.statusCode = 200;
        res.setHeader('content-type', 'application/octet-stream');
        res.end('x'.repeat(bytes));
        return;
      }
      case '/retry': {
        const hits = server.requests.filter((r) => (r.url ?? '').startsWith('/retry')).length;
        if (hits < 2) {
          res.statusCode = 503;
          res.setHeader('retry-after', '0');
          res.end('{}');
        } else {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ ok: true }));
        }
        return;
      }
      case '/problem':
        res.statusCode = 422;
        res.setHeader('content-type', 'application/problem+json');
        res.end(JSON.stringify({ type: 'https://example.test/validation', title: 'Validation failed', status: 422, detail: 'amount out of range' }));
        return;
      default:
        res.statusCode = 404;
        res.end('{}');
    }
  });
});

afterAll(async () => {
  await server.close();
});

function makeClient() {
  const guard = buildNetworkGuard({ allowLoopback: true }, `http://127.0.0.1:${server.port}`);
  return new HttpClient(guard);
}

const DEFAULT_OPTS = {
  timeoutMs: 4000,
  maxResponseBytes: 1024 * 1024,
  redirectPolicy: 'manual-same-origin' as const,
  maxRedirectHops: 3
};

describe('HTTP client', () => {
  it('supports GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS', async () => {
    const client = makeClient();
    const get = await client.request({ method: 'GET', url: `${server.url}/hello` }, DEFAULT_OPTS);
    expect(get.ok).toBe(true);
    if (get.ok) expect(get.result.status).toBe(200);

    for (const method of ['POST', 'PUT', 'PATCH']) {
      const outcome = await client.request(
        { method, url: `${server.url}/echo`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a: 1 }) },
        DEFAULT_OPTS
      );
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.result.status).toBe(200);
        const parsed = JSON.parse(outcome.result.bodyText ?? '{}') as { method: string; body: string };
        expect(parsed.method).toBe(method);
        expect(parsed.body).toBe(JSON.stringify({ a: 1 }));
      }
    }

    const del = await client.request({ method: 'DELETE', url: `${server.url}/echo` }, DEFAULT_OPTS);
    expect(del.ok).toBe(true);

    const head = await client.request({ method: 'HEAD', url: `${server.url}/hello` }, DEFAULT_OPTS);
    expect(head.ok).toBe(true);
    if (head.ok) {
      expect(head.result.status).toBe(200);
      expect(head.result.bodyText).toBeUndefined();
      expect(head.result.headers['x-method']).toBe('HEAD');
    }

    const options = await client.request({ method: 'OPTIONS', url: `${server.url}/hello` }, DEFAULT_OPTS);
    expect(options.ok).toBe(true);
    if (options.ok) expect(options.result.status).toBe(204);
  });

  it('classifies timeouts and aborts distinctly', async () => {
    const client = makeClient();
    const timeout = await client.request({ method: 'GET', url: `${server.url}/slow?ms=900` }, { ...DEFAULT_OPTS, timeoutMs: 80 });
    expect(timeout.ok).toBe(false);
    if (!timeout.ok) expect(timeout.failure.kind).toBe('timeout');

    const controller = new AbortController();
    const abortPromise = client.request(
      { method: 'GET', url: `${server.url}/slow?ms=900` },
      { ...DEFAULT_OPTS, timeoutMs: 5000, signal: controller.signal }
    );
    setTimeout(() => controller.abort(), 60);
    const aborted = await abortPromise;
    expect(aborted.ok).toBe(false);
    if (!aborted.ok) expect(aborted.failure.kind).toBe('aborted');
  });

  it.each(['manual-same-origin', 'follow'] as const)('counts each %s redirect hop against the run budget', async redirectPolicy => {
    const agent = createApiTestingAgent({
      target: { baseUrl: server.url, environment: 'test', mode: 'read-only' },
      network: { redirectPolicy }
    });
    const result = await agent.run({
      discovery: { routeCatalog: { operations: [{ method: 'GET', path: '/redirect' }] } }
    }, { budgets: { maxRequests: 1 }, persist: false });
    expect(result.status).toBe('incomplete');
    expect(result.counters.requests).toBe(1);
    expect(result.counters.testsBlocked).toBe(1);
    expect(result.coverage[0]?.tested).toBe(false);
  });

  it('follows same-origin redirects manually and preserves method on 307', async () => {
    const client = makeClient();
    const outcome = await client.request({ method: 'GET', url: `${server.url}/redirect` }, DEFAULT_OPTS);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.result.status).toBe(200);
      expect(outcome.result.redirects).toHaveLength(1);
      expect(outcome.result.redirects[0]).toContain('/hello');
    }

    const post = await client.request(
      { method: 'POST', url: `${server.url}/redirect-post`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kept: true }) },
      DEFAULT_OPTS
    );
    expect(post.ok).toBe(true);
    if (post.ok) {
      expect(post.result.status).toBe(200);
      const parsed = JSON.parse(post.result.bodyText ?? '{}') as { method: string; body: string };
      expect(parsed.method).toBe('POST');
      expect(parsed.body).toBe(JSON.stringify({ kept: true }));
    }
  });

  it('returns 3xx as-is under the error redirect policy', async () => {
    const client = makeClient();
    const outcome = await client.request({ method: 'GET', url: `${server.url}/redirect` }, { ...DEFAULT_OPTS, redirectPolicy: 'error' });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.result.status).toBe(302);
  });

  it('blocks redirect loops and cross-origin redirect targets', async () => {
    const client = makeClient();
    const loop = await client.request({ method: 'GET', url: `${server.url}/redirect-loop` }, DEFAULT_OPTS);
    expect(loop.ok).toBe(false);
    if (!loop.ok) expect(loop.failure.kind).toBe('blocked-redirect');

    const cross = await client.request({ method: 'GET', url: `${server.url}/redirect-private` }, DEFAULT_OPTS);
    expect(cross.ok).toBe(false);
    if (!cross.ok) {
      expect(cross.failure.kind).toBe('blocked-redirect');
      expect(cross.failure.message).toContain('not allowlisted');
    }
  });

  it('enforces the response size limit', async () => {
    const client = makeClient();
    const outcome = await client.request({ method: 'GET', url: `${server.url}/big?bytes=5000` }, { ...DEFAULT_OPTS, maxResponseBytes: 1024 });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.failure.kind).toBe('response-too-large');
  });

  it('retries retryable statuses and succeeds', async () => {
    const client = makeClient();
    const rateLimiter = new RateLimiter(0);
    const retries: number[] = [];
    const { outcome, retries: retryCount } = await sendWithRetry(
      client,
      rateLimiter,
      { method: 'GET', url: `${server.url}/retry` },
      DEFAULT_OPTS,
      {
        method: 'GET',
        rng: createRng(5),
        onRetry: (info) => retries.push(info.attempt)
      },
      { ...DEFAULT_RETRY_POLICY, initialDelayMs: 1, respectRetryAfter: true }
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.result.status).toBe(200);
    expect(retryCount).toBeGreaterThanOrEqual(1);
    expect(retries).toHaveLength(retryCount);
  });

  it('rate limiter spaces requests', async () => {
    const limiter = new RateLimiter(50);
    const start = Date.now();
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(35);
  });

  it('concurrency pool bounds parallelism and preserves order', async () => {
    let active = 0;
    let maxActive = 0;
    const pool = new ConcurrencyPool(2);
    const tasks = Array.from({ length: 8 }, (_, i) => async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return i * 10;
    });
    const results = await pool.run(tasks);
    expect(results).toEqual([0, 10, 20, 30, 40, 50, 60, 70]);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('classifies DNS, TLS, timeout and abort transport errors', () => {
    const withCause = (code: string, name = 'TypeError'): Error =>
      Object.assign(new Error('fetch failed'), { name, cause: { code } }) as Error;
    expect(classifyTransportError(withCause('ENOTFOUND')).kind).toBe('dns-failure');
    expect(classifyTransportError(withCause('EAI_AGAIN')).kind).toBe('dns-failure');
    expect(classifyTransportError(withCause('ECONNREFUSED')).kind).toBe('network-failure');
    expect(classifyTransportError(withCause('CERT_HAS_EXPIRED')).kind).toBe('tls-failure');
    expect(classifyTransportError(withCause('ERR_TLS_CERT_ALTNAME_INVALID')).kind).toBe('tls-failure');
    const timeout = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(classifyTransportError(timeout).kind).toBe('timeout');
    const controller = new AbortController();
    controller.abort();
    expect(classifyTransportError(timeout, controller.signal).kind).toBe('aborted');
  });
});

describe('retry policy decisions', () => {
  it('never retries POST without an idempotency key', () => {
    const decision = shouldRetry({ method: 'POST', attempt: 0, status: 503, hasIdempotencyKey: false }, DEFAULT_RETRY_POLICY);
    expect(decision.retry).toBe(false);
    expect(decision.reason).toContain('idempotency');
  });

  it('retries POST with an idempotency key', () => {
    const decision = shouldRetry({ method: 'POST', attempt: 0, status: 503, hasIdempotencyKey: true }, DEFAULT_RETRY_POLICY);
    expect(decision.retry).toBe(true);
  });

  it('does not retry non-retryable statuses or failures', () => {
    expect(shouldRetry({ method: 'GET', attempt: 0, status: 404, hasIdempotencyKey: false }, DEFAULT_RETRY_POLICY).retry).toBe(false);
    expect(
      shouldRetry({ method: 'GET', attempt: 0, failure: { kind: 'tls-failure', code: 'X', message: '' }, hasIdempotencyKey: false }, DEFAULT_RETRY_POLICY).retry
    ).toBe(false);
    expect(
      shouldRetry({ method: 'GET', attempt: 0, failure: { kind: 'aborted', code: 'X', message: '' }, hasIdempotencyKey: false }, DEFAULT_RETRY_POLICY).retry
    ).toBe(false);
  });

  it('respects the attempt budget', () => {
    const decision = shouldRetry({ method: 'GET', attempt: 2, status: 503, hasIdempotencyKey: false }, DEFAULT_RETRY_POLICY);
    expect(decision.retry).toBe(false);
  });

  it('parses Retry-After headers', () => {
    expect(parseRetryAfter('2')).toBe(2000);
    expect(parseRetryAfter('not-a-date')).toBeUndefined();
    const future = new Date(Date.now() + 5000).toUTCString();
    expect(parseRetryAfter(future)).toBeGreaterThan(4000);
  });

  it('jitter stays deterministic for a given rng', () => {
    const rngA = createRng(1);
    const rngB = createRng(1);
    const a = [jitter(100, 0.5, () => rngA.next()), jitter(100, 0.5, () => rngA.next())];
    const b = [jitter(100, 0.5, () => rngB.next()), jitter(100, 0.5, () => rngB.next())];
    expect(a).toEqual(b);
  });
});
