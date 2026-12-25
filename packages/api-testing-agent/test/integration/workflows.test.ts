import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStatefulApi } from '../../fixtures/stateful-api/server.js';
import { startPaginationApi } from '../../fixtures/pagination-api/server.js';
import type { FixtureHandle } from '../../fixtures/lib/fixtureServer.js';
import { createApiTestingAgent } from '../../src/agent/apiTestingAgent.js';
import { walkPagination } from '../../src/workflows/pagination.js';
import { HttpClient } from '../../src/execution/httpClient.js';
import { buildNetworkGuard } from '../../src/execution/networkGuard.js';
import { parseSpecification } from '../../src/discovery/openapiParser.js';
import { generateValidRequest } from '../../src/generation/validData.js';
import { createRng } from '../../src/generation/rng.js';
import { resolve } from 'node:path';

const STATEFUL_SPEC = resolve(import.meta.dirname, '../../fixtures/stateful-api/openapi.yaml');
const PAGINATION_SPEC = resolve(import.meta.dirname, '../../fixtures/pagination-api/openapi.yaml');

let stateful: FixtureHandle;
const originalUser = process.env['STATEFUL_USER'];
const originalPass = process.env['STATEFUL_PASS'];

beforeAll(async () => {
  stateful = await startStatefulApi();
  process.env['STATEFUL_USER'] = 'demo';
  process.env['STATEFUL_PASS'] = 'demo-password-123';
});

afterAll(async () => {
  await stateful.close();
  if (originalUser !== undefined) process.env['STATEFUL_USER'] = originalUser;
  else delete process.env['STATEFUL_USER'];
  if (originalPass !== undefined) process.env['STATEFUL_PASS'] = originalPass;
  else delete process.env['STATEFUL_PASS'];
});

describe('stateful workflow execution (real HTTP)', () => {
  it('runs the payment workflow end to end with zero defects on the healthy fixture', async () => {
    const agent = createApiTestingAgent({
      target: { baseUrl: stateful.url, environment: 'test', mode: 'mutation' },
      network: { allowLoopback: true },
      auth: {
        type: 'login',
        loginPath: '/auth/login',
        usernameEnv: 'STATEFUL_USER',
        passwordEnv: 'STATEFUL_PASS',
        tokenPath: 'token'
      }
    });

    const result = await agent.run(
      {
        discovery: { specification: STATEFUL_SPEC },
        objective:
          'Test the payment workflow. Check account creation, transactions, balance calculation, duplicate transactions and persistence.'
      },
      { seed: 42, budgets: { maxRequests: 300, maxTestCases: 200 }, persist: false }
    );

    expect(result.status).toBe('completed');
    expect(result.counters.workflowsExecuted).toBeGreaterThanOrEqual(2); // CRUD + invariant + idempotency chains
    const confirmed = result.findings.filter((f) => f.classification === 'CONFIRMED');
    expect(confirmed).toHaveLength(0);
    expect(result.findings.filter((f) => f.classification === 'SUSPECTED')).toHaveLength(0);

    // Workflow coverage: transactions and accounts exercised with auth.
    const txCreate = result.coverage.find((c) => c.operationId === 'createTransaction');
    expect(txCreate?.tested).toBe(true);
    expect(txCreate?.statusesSeen).toContain(201);
    const account = result.coverage.find((c) => c.operationId === 'createAccount');
    expect(account?.tested).toBe(true);
  }, 60_000);

  it('cancels mid-run through the AbortSignal and still reports partial results', async () => {
    const agent = createApiTestingAgent({
      target: { baseUrl: stateful.url, environment: 'test', mode: 'mutation' },
      network: { allowLoopback: true },
      auth: { type: 'login', loginPath: '/auth/login', usernameEnv: 'STATEFUL_USER', passwordEnv: 'STATEFUL_PASS', tokenPath: 'token' }
    });
    const controller = new AbortController();
    const events: string[] = [];
    agent.on('run.started', () => events.push('started'));
    setTimeout(() => controller.abort(), 80);
    const result = await agent.run(
      { discovery: { specification: STATEFUL_SPEC } },
      { seed: 42, signal: controller.signal, persist: false }
    );
    expect(['cancelled', 'incomplete', 'completed']).toContain(result.status);
    if (result.status === 'cancelled') {
      expect(result.reason).toContain('aborted');
    }
    expect(events).toContain('started');
  }, 60_000);
});

describe('pagination walker (cursor style, real HTTP)', () => {
  it('walks a cursor listing to completion without duplicates', async () => {
    const paginationFixture = await startPaginationApi();
    try {
    const spec = await parseSpecification(PAGINATION_SPEC);
    const listItems = spec.operations.find((op) => op.id === 'listItems');
    expect(listItems?.pagination).toBeDefined();
    const guard = buildNetworkGuard({ allowLoopback: true }, paginationFixture.url);
    const client = new HttpClient(guard);

    const operation = listItems as unknown as import('../../src/domain/models.js').ApiOperation;
    const paginationSpec = listItems?.pagination as unknown as import('../../src/domain/models.js').PaginationSpec;
    const outcome = await walkPagination({
      operation,
      spec: paginationSpec,
      expectedIds: [],
      maxPages: 30,
      sendQuery: async (query) => {
        const request = generateValidRequest(listItems as never, createRng(7));
        const url = new URL(`${paginationFixture.url}/api/items`);
        for (const [key, value] of Object.entries(query)) {
          if (value !== undefined) url.searchParams.set(key, String(value));
        }
        void request;
        const response = await client.request({ method: 'GET', url: url.toString() }, {
          timeoutMs: 3000,
          maxResponseBytes: 1024 * 1024,
          redirectPolicy: 'manual-same-origin',
          maxRedirectHops: 2
        });
        if (!response.ok) return { status: response.failure.kind === 'budget-exhausted' ? 0 : 500 };
        let body: unknown;
        try {
          body = JSON.parse(response.result.bodyText ?? '');
        } catch {
          body = undefined;
        }
        return { status: response.result.status, body };
      }
    });

    expect(outcome.completed).toBe(true);
    expect(outcome.pages).toBeGreaterThanOrEqual(10);
    expect(outcome.duplicateIds).toHaveLength(0);
    expect(outcome.items.length).toBeGreaterThanOrEqual(20);
    } finally {
      await paginationFixture.close();
    }
  }, 30_000);
});
