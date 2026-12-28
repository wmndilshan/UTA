/**
 * Regression artifact generation: self-contained JSON definitions with setup
 * steps, TypeScript test exports and executable (secret-free) curl scripts.
 *
 * A regression is REPLAYABLE when its main request plus setup steps can be
 * re-executed against a fresh server (placeholder `{{setup.N.id}}` resolves
 * to identifiers created by the setup steps). Multi-request findings such as
 * pagination walks are marked replayable: false and covered by full re-runs.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApiKnowledge, ApiOperation, Finding, TestCase } from '../domain/models.js';
import type { Redactor } from '../domain/redaction.js';
import { createRng, deriveSeed } from '../generation/rng.js';
import { generateValidRequest } from '../generation/validData.js';
import { collectionPathOf } from '../understanding/resourceGraph.js';

export interface RegressionRequest {
  method: string;
  path: string;
  pathParams?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  headers: Record<string, string>;
  body?: unknown;
  contentType?: string;
}

export interface RegressionCase {
  schemaVersion: '1';
  name: string;
  finding: {
    fingerprint: string;
    category: string;
    operation: { method: string; path: string };
    subject: string;
    expected: string;
    actual: string;
    classification: string;
  };
  seed: number;
  expectedDefect: boolean;
  replayable: boolean;
  setup: RegressionRequest[];
  request: RegressionRequest;
  assertions: Array<{
    type: string;
    statuses?: number[];
    invariant?: string;
    fields?: Record<string, unknown>;
    description: string;
    severity: string;
  }>;
}

const NON_REPLAYABLE_ASSERTIONS = new Set(['pagination-no-duplicates', 'pagination-completeness', 'idempotent-same-id']);

export function buildRegressionCase(
  finding: Finding,
  testCase: TestCase,
  knowledge?: ApiKnowledge,
  extraAssertions: Array<TestCase['assertions'][number]> = []
): RegressionCase {
  const safeHeaders: Record<string, string> = {};
  for (const [key, value] of Object.entries(testCase.request.headers ?? {})) {
    // Never embed auth material; consumers inject credentials via env.
    if (/authorization|cookie|token|api[-_]?key|secret/i.test(key)) continue;
    safeHeaders[key] = value;
  }

  const mergedAssertions = mergeRegressionAssertions(testCase, extraAssertions);
  const firstFailed = mergedAssertions.find((a) => a.severity === 'defect');
  const persistence = mergedAssertions.find((a) => a.type === 'persistence-equals');
  const resourceGonePresent = mergedAssertions.some((a) => a.type === 'resource-gone');
  const isUpdatePersistence = persistence !== undefined && persistence.description.includes('read after update');
  const isCreateReadPersistence = persistence !== undefined && !isUpdatePersistence;
  const isResourceGone = resourceGonePresent;
  const isNonReplayable =
    NON_REPLAYABLE_ASSERTIONS.has(firstFailed?.type ?? '') ||
    extraAssertions.some((a) => a.type === 'invariant'); // state-delta invariants need workflow context
  const needsSetup = Object.keys(testCase.request.pathParams ?? {}).length > 0 && testCase.workflow !== undefined;

  let setup: RegressionRequest[] = [];
  let pathParams: Record<string, string> | undefined = testCase.request.pathParams;

  if (knowledge !== undefined && (needsSetup || persistence !== undefined || isResourceGone)) {
    const built = buildSetup(finding, testCase, knowledge, { isUpdatePersistence, isCreateReadPersistence, isResourceGone }, persistence);
    if (built !== undefined) {
      setup = built.setup;
      pathParams = built.pathParams;
    }
  }

  return {
    schemaVersion: '1',
    name: regressionName(finding),
    finding: {
      fingerprint: finding.fingerprint,
      category: finding.category,
      operation: { method: finding.operation.method, path: finding.operation.path },
      subject: finding.subject,
      expected: finding.expected,
      actual: finding.actual,
      classification: finding.classification
    },
    seed: testCase.seed,
    expectedDefect: finding.classification === 'CONFIRMED' || finding.classification === 'SUSPECTED',
    replayable: !isNonReplayable,
    setup,
    request: {
      method: testCase.request.method,
      path: testCase.request.path,
      pathParams,
      query: testCase.request.query,
      headers: safeHeaders,
      body: testCase.request.body,
      contentType: testCase.request.contentType
    },
    // resource-gone scenarios: the lifecycle assertion IS the status
    // expectation; a plain status-in [200] would contradict it on the
    // corrected variant.
    assertions: isResourceGone ? mergedAssertions.filter((a) => a.type !== 'status-in') : mergedAssertions
  };
}

function buildSetup(
  finding: Finding,
  testCase: TestCase,
  knowledge: ApiKnowledge,
  flags: { isUpdatePersistence: boolean; isCreateReadPersistence: boolean; isResourceGone: boolean },
  persistenceAssertion?: { fields?: Record<string, unknown> }
): { setup: RegressionRequest[]; pathParams: Record<string, string> } | undefined {
  const ownerPath = collectionPathOf(finding.operation.path);
  const owner = knowledge.resources.find((r) => r.pathTemplate === ownerPath);
  const byId = new Map(knowledge.spec.operations.map((op) => [op.id, op]));
  const create = owner?.operations.create !== undefined ? byId.get(owner.operations.create) : undefined;
  const update = owner?.operations.update !== undefined ? byId.get(owner.operations.update) : undefined;
  const del = owner?.operations.delete !== undefined ? byId.get(owner.operations.delete) : undefined;
  if (create === undefined) return undefined;

  const setup: RegressionRequest[] = [];
  const rng = createRng(deriveSeed(testCase.seed, 'regression-setup', finding.fingerprint));

  const fields = (persistenceAssertion?.fields ?? {}) as Record<string, unknown>;
  const createBody =
    flags.isCreateReadPersistence && Object.keys(fields).length > 0
      ? generatedWithOverrides(create, rng, fields)
      : generateValidRequest(create, rng).body;
  setup.push(toRegressionRequest(create, createBody));
  const placeholder = '{{setup.0.id}}';

  if (flags.isUpdatePersistence && update !== undefined) {
    setup.push(toRegressionRequest(update, fields));
  }
  if (flags.isResourceGone && del !== undefined) {
    setup.push(toRegressionRequest(del, undefined));
  }

  const pathParams: Record<string, string> = { ...(testCase.request.pathParams ?? {}) };
  for (const key of Object.keys(pathParams)) {
    pathParams[key] = placeholder;
  }
  return { setup, pathParams };
}

function mergeRegressionAssertions(
  testCase: TestCase,
  extraAssertions: Array<TestCase['assertions'][number]>
): RegressionCase['assertions'] {
  const merged: RegressionCase['assertions'] = [];
  const seen = new Set<string>();
  for (const assertion of [...testCase.assertions, ...extraAssertions]) {
    const key = `${assertion.type}:${assertion.invariant ?? ''}:${assertion.description}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({
      type: assertion.type,
      statuses: assertion.statuses,
      invariant: assertion.invariant,
      fields: assertion.fields,
      description: assertion.description,
      severity: assertion.severity
    });
  }
  return merged;
}

function generatedWithOverrides(operation: ApiOperation, rng: ReturnType<typeof createRng>, overrides: Record<string, unknown>): unknown {
  const request = generateValidRequest(operation, rng);
  if (request.body === null || typeof request.body !== 'object' || Array.isArray(request.body)) return request.body;
  return { ...(request.body as Record<string, unknown>), ...overrides };
}

function toRegressionRequest(operation: ApiOperation, body: unknown): RegressionRequest {
  const rng = createRng(deriveSeed(1, 'setup', operation.id, operation.path));
  const generated = generateValidRequest(operation, rng);
  // Later setup steps always reference the first created resource.
  const pathParams: Record<string, string> = {};
  for (const match of operation.path.matchAll(/\{([^{}]+)\}/g)) {
    const name = match[1] as string;
    pathParams[name] = '{{setup.0.id}}';
  }
  return {
    method: operation.method,
    path: operation.path,
    pathParams: Object.keys(pathParams).length > 0 ? pathParams : undefined,
    query: generated.query,
    headers: {},
    body: body !== undefined ? body : generated.body,
    contentType: generated.contentType
  };
}

export function regressionName(finding: Finding): string {
  const slug = `${finding.category}-${finding.operation.method.toLowerCase()}-${finding.operation.path
    .replace(/\//g, '-')
    .replace(/[^a-z0-9-]/gi, '')}-${finding.subject.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '')}`
    .toLowerCase();
  return slug.slice(0, 120);
}

export function toTypeScriptExport(regression: RegressionCase): string {
  return `// Auto-generated by api-testing-agent — regression test for finding ${regression.finding.fingerprint}.
// RED on the defective variant, GREEN on the corrected variant (identical assertions).
// Setup steps recreate the required state; {{setup.0.id}} resolves at runtime.
// Usage: supply any executor implementing RegressionExecutor (see SDK createRegressionExecutor).

export interface RegressionCaseDef {
  schemaVersion: '1';
  name: string;
  finding: Record<string, unknown>;
  seed: number;
  expectedDefect: boolean;
  replayable: boolean;
  setup: Array<Record<string, unknown>>;
  request: Record<string, unknown>;
  assertions: Array<Record<string, unknown>>;
}

export interface RegressionExecutor {
  run(regression: RegressionCaseDef): Promise<{ name: string; passed: boolean; failure?: string }>;
}

export const regression: RegressionCaseDef = ${JSON.stringify(regression, null, 2)} as RegressionCaseDef;

export async function check(executor: RegressionExecutor): Promise<{ name: string; passed: boolean; failure?: string }> {
  return executor.run(regression);
}
`;
}

export function toCurlScript(regression: RegressionCase, baseUrl: string, redactor: Redactor): string {
  const lines: string[] = [];
  lines.push('#!/usr/bin/env bash');
  lines.push(`# Auto-generated reproduction for finding ${regression.finding.fingerprint} (${regression.finding.category}).`);
  lines.push(`# Expected: ${regression.finding.expected}`);
  lines.push(`# Actual (defective variant): ${regression.finding.actual}`);
  lines.push('# Secrets are injected through environment variables, never inlined.');
  if (regression.setup.length > 0) {
    lines.push('# Setup step(s) recreate the required state first (ids extracted with jq).');
    for (const step of regression.setup) {
      const url = buildUrl(baseUrl, step);
      lines.push(`SETUP_RESPONSE=$(curl -s -X ${step.method} "${url}" \\`);
      if (step.contentType !== undefined) lines.push(`  -H "Content-Type: ${step.contentType}" \\`);
      lines.push('  ${API_TEST_TOKEN:+-H "Authorization: Bearer $API_TEST_TOKEN"} \\');
      if (step.body !== undefined) {
        const bodyText = typeof step.body === 'string' ? step.body : JSON.stringify(step.body);
        lines.push(`  -d '${redactor.redactText(bodyText).replace(/'/g, "'\\''")}' \\`);
      }
      lines.push('  )');
      lines.push('SETUP_ID=$(printf %s "$SETUP_RESPONSE" | jq -r ".id // .accountId // .orderId // empty")');
    }
  }
  const main = { ...regression.request, pathParams: resolveForCurl(regression) };
  const url = buildUrl(baseUrl, main);
  lines.push(`STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X ${regression.request.method} "${url}" \\`);
  if (regression.request.contentType !== undefined) {
    lines.push(`  -H "Content-Type: ${regression.request.contentType}" \\`);
  }
  lines.push('  ${API_TEST_TOKEN:+-H "Authorization: Bearer $API_TEST_TOKEN"} \\');
  if (regression.request.body !== undefined) {
    const bodyText = typeof regression.request.body === 'string' ? regression.request.body : JSON.stringify(regression.request.body);
    lines.push(`  -d '${redactor.redactText(bodyText).replace(/'/g, "'\\''")}' \\`);
  }
  lines.push(`  )`);
  lines.push('echo "$STATUS" | grep -qE "^(' + expectedStatusPattern(regression) + ')$" && echo "GREEN (status $STATUS)" || echo "RED (status $STATUS)"');
  lines.push('');
  return lines.join('\n');
}

function resolveForCurl(regression: RegressionCase): Record<string, string> | undefined {
  if (regression.request.pathParams === undefined) return undefined;
  const resolved: Record<string, string> = { ...regression.request.pathParams };
  for (const [key, value] of Object.entries(resolved)) {
    if (typeof value === 'string' && value.includes('{{setup.')) {
      resolved[key] = '"$SETUP_ID"';
    }
  }
  return resolved;
}

function buildUrl(baseUrl: string, request: RegressionRequest): string {
  let path = request.path;
  for (const [key, value] of Object.entries(request.pathParams ?? {})) {
    path = path.replace(`{${key}}`, typeof value === 'string' && value.includes('{{setup.') ? '"$SETUP_ID"' : encodeURIComponent(String(value)));
  }
  const query = Object.entries(request.query ?? {})
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  return query.length > 0 ? `${baseUrl}${path}?${query}` : `${baseUrl}${path}`;
}

function expectedStatusPattern(regression: RegressionCase): string {
  const statuses = regression.assertions.find((a) => a.type === 'status-in')?.statuses;
  if (statuses !== undefined && statuses.length > 0) {
    // A rejection assertion lists every 4xx; keep the reproduction check readable.
    const allClientErrors = statuses.length === 100 && statuses.every((status, index) => status === 400 + index);
    return allClientErrors ? '4\\d\\d' : statuses.join('|');
  }
  const notStatus = regression.assertions.find((a) => a.type === 'not-status')?.statuses;
  if (notStatus !== undefined && notStatus.length > 0) {
    return '4\\d\\d|5\\d\\d';
  }
  return '2\\d\\d';
}

export interface RegressionWriteResult {
  jsonPath: string;
  tsPath: string;
  curlPath: string;
}

export async function writeRegressionArtifacts(
  dir: string,
  regression: RegressionCase,
  baseUrl: string,
  redactor: Redactor
): Promise<RegressionWriteResult> {
  await mkdir(join(dir, 'regressions'), { recursive: true });
  await mkdir(join(dir, 'reproductions'), { recursive: true });
  const name = regression.name;
  const jsonPath = join(dir, 'regressions', `${name}.json`);
  const tsPath = join(dir, 'regressions', `${name}.ts`);
  const curlPath = join(dir, 'reproductions', `${name}.sh`);
  await writeFile(jsonPath, JSON.stringify(regression, null, 2), 'utf8');
  await writeFile(tsPath, toTypeScriptExport(regression), 'utf8');
  await writeFile(curlPath, toCurlScript(regression, baseUrl, redactor), 'utf8');
  return { jsonPath, tsPath, curlPath };
}
