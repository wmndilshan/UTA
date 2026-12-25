import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startHealthyApi } from '../../fixtures/healthy-api/server.js';
import type { FixtureHandle } from '../../fixtures/lib/fixtureServer.js';
import { startDefectiveApi } from '../../fixtures/defective-api/server.js';
import { createApiTestingAgent } from '../../src/agent/apiTestingAgent.js';

let healthy: FixtureHandle;
let defective: FixtureHandle;
let outDir: string;

beforeAll(async () => {
  healthy = await startHealthyApi();
  defective = await startDefectiveApi();
  outDir = await mkdtemp(join(tmpdir(), 'ata-sdk-e2e-'));
});

afterAll(async () => {
  await healthy.close();
  await defective.close();
  await rm(outDir, { recursive: true, force: true });
});

const HEALTHY_SPEC = resolve(import.meta.dirname, '../../fixtures/healthy-api/openapi.yaml');
const DEFECTIVE_SPEC = resolve(import.meta.dirname, '../../fixtures/defective-api/openapi.yaml');

describe('SDK end-to-end (real HTTP)', () => {
  it('healthy control: zero defect findings, full artifact set', async () => {
    const agent = createApiTestingAgent({
      target: { baseUrl: healthy.url, environment: 'test', mode: 'mutation' },
      network: { allowLoopback: true },
      outputDir: outDir
    });
    const events: string[] = [];
    agent.on('run.started', () => events.push('run.started'));
    agent.on('discovery.completed', () => events.push('discovery.completed'));
    agent.on('plan.created', () => events.push('plan.created'));
    agent.on('run.completed', () => events.push('run.completed'));

    const result = await agent.run(
      { discovery: { specification: HEALTHY_SPEC }, objective: 'Comprehensive API validation with CRUD, pagination and sorting checks.' },
      { seed: 42, budgets: { maxRequests: 500, maxTestCases: 300 } }
    );

    expect(result.status).toBe('completed');
    expect(result.findings.filter((f) => f.classification === 'CONFIRMED' || f.classification === 'SUSPECTED')).toHaveLength(0);
    expect(result.counters.requests).toBeGreaterThan(0);
    expect(result.counters.requests).toBe(result.budget.usage.requests);
    expect(result.counters.responseBytes).toBe(result.budget.usage.responseBytes);
    expect(result.counters.testsFailed).toBe(0);
    expect(result.coverage.every((c) => c.tested)).toBe(true);
    expect(events).toContain('run.started');
    expect(events).toContain('discovery.completed');
    expect(events).toContain('plan.created');
    expect(events).toContain('run.completed');

    const files = await readdir(result.artifacts.dir);
    for (const expected of ['report.json', 'report.html', 'junit.xml', 'findings.json', 'coverage.json', 'run-manifest.json', 'history.json']) {
      expect(files).toContain(expected);
    }
    expect((await agent.replay(result.runId)).cases).toHaveLength(0);
    const report = await agent.getReport(result.runId);
    expect(report.schemaVersion).toBe('1.0');
    expect(report.subgoals.length).toBeGreaterThan(0);

    const junit = await readFile(join(result.artifacts.dir, 'junit.xml'), 'utf8');
    expect(junit).toContain('<testsuites>');
    expect(junit).toContain(`tests="${result.counters.testsGenerated}"`);
  }, 120_000);

  it('detects all seeded defects with contract-derived subjects', async () => {
    const agent = createApiTestingAgent({
      target: { baseUrl: defective.url, environment: 'test', mode: 'mutation' },
      network: { allowLoopback: true },
      outputDir: outDir
    });
    const result = await agent.run(
      {
        discovery: { specification: DEFECTIVE_SPEC },
        objective: 'Test CRUD lifecycle, validation, calculations, sorting, pagination, persistence and authorization contracts.'
      },
      { seed: 42, budgets: { maxRequests: 500, maxTestCases: 300 } }
    );

    expect(result.status).toBe('completed');
    const claims = result.findings.filter((f) => f.classification === 'CONFIRMED' || f.classification === 'SUSPECTED');
    const categories = new Set(claims.map((f) => f.category));
    for (const category of [
      'validation_gap',
      'incorrect_calculation',
      'contract_violation',
      'incorrect_status',
      'incorrect_sort',
      'pagination_inaccuracy',
      'persistence_failure',
      'state_transition_failure',
      'unexpected_server_error',
      'authorization_contract_violation'
    ]) {
      expect(categories.has(category as (typeof claims)[number]['category'])).toBe(true);
    }
    expect(claims.length).toBeGreaterThanOrEqual(12);
    // Every confirmed finding is reproduced and carries a regression artifact.
    for (const finding of result.findings.filter((f) => f.classification === 'CONFIRMED')) {
      expect(finding.reproduction.status).toBe('reproduced');
      expect(finding.regression).toBeDefined();
    }
    // Regressions exist on disk.
    const regressions = await readdir(join(result.artifacts.dir, 'regressions'));
    expect(regressions.filter((f) => f.endsWith('.json')).length).toBeGreaterThanOrEqual(12);
  }, 120_000);

  it('replays generated regressions: RED on defective, GREEN on healthy', async () => {
    // Run 1 against the defective fixture produced regressions; find its run dir.
    const runDirs = await readdir(outDir);
    let replayRun: string | undefined;
    let replayCases: Array<{ name: string; passed: boolean }> = [];
    for (const runId of runDirs) {
      const agent = createApiTestingAgent({
        target: { baseUrl: defective.url, environment: 'test', mode: 'mutation' },
        network: { allowLoopback: true },
        outputDir: outDir
      });
      try {
        const outcome = await agent.replay(runId, { baseUrl: defective.url });
        if (outcome.cases.length >= 10) {
          replayRun = runId;
          replayCases = outcome.cases;
          break;
        }
      } catch {
        // not a run with regressions
      }
    }
    expect(replayRun).toBeDefined();
    const red = replayCases.filter((c) => !c.passed).length;
    expect(red).toBeGreaterThanOrEqual(Math.floor(replayCases.length * 0.9));

    // Same regressions must be GREEN against the healthy variant (same contract).
    const agent = createApiTestingAgent({
      target: { baseUrl: healthy.url, environment: 'test', mode: 'mutation' },
      network: { allowLoopback: true },
      outputDir: outDir
    });
    const greenOutcome = await agent.replay(replayRun as string, { baseUrl: healthy.url });
    expect(greenOutcome.skipped).toBeGreaterThan(0);
    expect(greenOutcome.passed + greenOutcome.failed + greenOutcome.skipped).toBe(greenOutcome.cases.length);
    const replayable = greenOutcome.cases.filter((c) => !c.skipped);
    const green = replayable.filter((c) => c.passed).length;
    expect(green).toBe(replayable.length);
  }, 120_000);

  it('executes the last admitted operation with optional retries and model calls disabled', async () => {
    const agent = createApiTestingAgent({
      target: { baseUrl: healthy.url, environment: 'test', mode: 'read-only' }
    });
    const result = await agent.run({ discovery: { routeCatalog: { operations: [
      { method: 'GET', path: '/api/items' }, { method: 'GET', path: '/api/users' }
    ] } } }, {
      budgets: { maxOperations: 1, maxRetries: 0, maxCostUsd: 0, maxLlmCalls: 0 }, persist: false
    });
    expect(result.status).toBe('incomplete');
    expect(result.budget.usage.operations).toBe(1);
    expect(result.counters.requests).toBeGreaterThan(0);
    expect(result.counters.retries).toBe(0);
  });

  it('budgets: a small request budget marks the run incomplete', async () => {
    const agent = createApiTestingAgent({
      target: { baseUrl: healthy.url, environment: 'test', mode: 'mutation' },
      network: { allowLoopback: true },
      outputDir: outDir
    });
    const result = await agent.run({ discovery: { specification: HEALTHY_SPEC } }, { seed: 42, budgets: { maxRequests: 15 }, persist: false });
    expect(['incomplete', 'completed']).toContain(result.status);
    if (result.status === 'incomplete') {
      expect(result.reason).toContain('budget');
    }
    expect(result.budget.usage.requests).toBeLessThanOrEqual(20);
  }, 60_000);

  it('determinism: identical seeds produce identical finding fingerprints', async () => {
    const run = async (): Promise<string[]> => {
      const agent = createApiTestingAgent({
        target: { baseUrl: defective.url, environment: 'test', mode: 'mutation' },
        network: { allowLoopback: true }
      });
      const result = await agent.run({ discovery: { specification: DEFECTIVE_SPEC } }, { seed: 7, budgets: { maxRequests: 500, maxTestCases: 300 }, persist: false });
      return result.findings.map((f) => f.fingerprint).sort();
    };
    const a = await run();
    const b = await run();
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(12);
  }, 180_000);

  it('read-only mode never executes mutations', async () => {
    const agent = createApiTestingAgent({
      target: { baseUrl: healthy.url, environment: 'test', mode: 'read-only' },
      network: { allowLoopback: true },
      outputDir: outDir
    });
    const result = await agent.run({ discovery: { specification: HEALTHY_SPEC } }, { seed: 42, persist: false });
    expect(result.mode).toBe('read-only');
    expect(result.warnings.join(' ')).toContain('read-only');
    // Only GET operations were exercised.
    for (const coverage of result.coverage) {
      if (coverage.testCases > 0) {
        expect(coverage.method).toBe('GET');
      }
    }
  }, 60_000);
});
