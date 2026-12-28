import { describe, expect, it } from 'vitest';
import type { ApiOperation, AssertionResult, TestCase } from '../../src/domain/models.js';
import { classifyFailure } from '../../src/investigation/classifier.js';
import { findingFingerprint } from '../../src/investigation/fingerprints.js';
import { minimizeTestCase } from '../../src/investigation/minimizer.js';
import { buildRegressionCase, toCurlScript, toTypeScriptExport } from '../../src/investigation/regressionGenerator.js';
import { createRedactor } from '../../src/domain/redaction.js';
import { parseSpecification } from '../../src/discovery/openapiParser.js';
import { buildApiKnowledge } from '../../src/understanding/apiKnowledge.js';
import { resolve } from 'node:path';

function makeOp(overrides: Partial<ApiOperation> = {}): ApiOperation {
  return {
    id: 'createUser',
    method: 'POST',
    path: '/users',
    tags: [],
    deprecated: false,
    parameters: [],
    responses: { '201': { statusCode: '201' } },
    security: [],
    invariants: [],
    provenance: 'SPECIFIED',
    ...overrides
  };
}

function makeCase(overrides: Partial<TestCase> = {}): TestCase {
  return {
    id: 'tc-1',
    kind: 'negative',
    name: 'case',
    operationId: 'createUser',
    seed: 1,
    request: { method: 'POST', path: '/users', body: { a: 1, b: 'xxxxx', c: { d: 2 } } },
    assertions: [],
    priority: 40,
    ...overrides
  };
}

function failedAssertion(type: string, subject?: string, statuses?: number[]): AssertionResult {
  return {
    assertion: { type: type as AssertionResult['assertion']['type'], statuses, description: 'desc', severity: 'defect' },
    outcome: 'failed',
    message: 'failed',
    subject
  };
}

const CLIENT_ERRORS = Array.from({ length: 100 }, (_, index) => 400 + index);

describe('defect classification', () => {
  it('routes transport failures to ENVIRONMENT_FAILURE, never to defects', () => {
    for (const classification of ['network-failure', 'timeout', 'dns-failure', 'tls-failure', 'response-too-large'] as const) {
      const outcome = classifyFailure({
        testCase: makeCase(),
        operation: makeOp(),
        failedAssertion: failedAssertion('status-in'),
        transportFailure: { classification, code: 'X' }
      });
      expect(outcome?.classification).toBe('ENVIRONMENT_FAILURE');
      expect(outcome?.isDefectCandidate).toBe(false);
    }
  });

  it('documented constraint violations are CONFIRMED validation gaps', () => {
    const outcome = classifyFailure({
      testCase: makeCase({ violation: { kind: 'minimum', field: 'body.amount', documented: true, expected: '>= 0' } }),
      operation: makeOp(),
      failedAssertion: failedAssertion('not-status', 'request.body.amount.minimum')
    });
    expect(outcome?.category).toBe('validation_gap');
    expect(outcome?.classification).toBe('CONFIRMED');
  });

  it('a 4xx rejection assertion flags an accepted documented violation as a CONFIRMED validation gap', () => {
    const outcome = classifyFailure({
      testCase: makeCase({ violation: { kind: 'maximum', field: 'query.limit', documented: true, expected: '<= 500' } }),
      operation: makeOp({ method: 'GET', path: '/offers' }),
      failedAssertion: failedAssertion('status-in', 'request.query.limit.maximum', CLIENT_ERRORS),
      responseStatus: 200
    });
    expect(outcome?.category).toBe('validation_gap');
    expect(outcome?.classification).toBe('CONFIRMED');
  });

  it('a 5xx on a documented constraint violation is a CONFIRMED server error, never a rejection', () => {
    const outcome = classifyFailure({
      testCase: makeCase({ violation: { kind: 'type', field: 'query.limit', documented: true, expected: 'integer' } }),
      operation: makeOp({ method: 'GET', path: '/offers' }),
      failedAssertion: failedAssertion('status-in', 'request.query.limit.type', CLIENT_ERRORS),
      responseStatus: 500
    });
    expect(outcome?.category).toBe('unexpected_server_error');
    expect(outcome?.classification).toBe('CONFIRMED');
    expect(outcome?.severity).toBe('major');
  });

  it('undocumented constraint observations stay INCONCLUSIVE', () => {
    const outcome = classifyFailure({
      testCase: makeCase({ violation: { kind: 'malformed', field: 'body', documented: false, expected: 'json' } }),
      operation: makeOp(),
      failedAssertion: failedAssertion('not-status')
    });
    expect(outcome?.classification).toBe('INCONCLUSIVE');
    expect(outcome?.isDefectCandidate).toBe(false);
  });

  it('auth kind failures become authorization contract violations', () => {
    const outcome = classifyFailure({
      testCase: makeCase({ kind: 'auth' }),
      operation: makeOp({ method: 'GET', path: '/admin' }),
      failedAssertion: failedAssertion('not-status')
    });
    expect(outcome?.category).toBe('authorization_contract_violation');
    expect(outcome?.classification).toBe('CONFIRMED');
    expect(outcome?.severity).toBe('critical');
  });

  it('schema, persistence, invariant and lifecycle findings map to their categories', () => {
    const cases: Array<[string, string]> = [
      ['schema-valid', 'contract_violation'],
      ['persistence-equals', 'persistence_failure'],
      ['resource-gone', 'state_transition_failure'],
      ['idempotent-same-id', 'data_integrity'],
      ['sorted-monotonic', 'incorrect_sort'],
      ['pagination-no-duplicates', 'pagination_inaccuracy'],
      ['invariant', 'incorrect_calculation']
    ];
    for (const [type, category] of cases) {
      const outcome = classifyFailure({
        testCase: makeCase({ kind: 'workflow' }),
        operation: makeOp(),
        failedAssertion: failedAssertion(type)
      });
      expect(outcome?.category).toBe(category);
      expect(outcome?.classification).toBe('CONFIRMED');
    }
  });

  it('invariant evaluation errors are INCONCLUSIVE, not calculation defects', () => {
    const outcome = classifyFailure({
      testCase: makeCase(),
      operation: makeOp(),
      failedAssertion: { ...failedAssertion('invariant'), outcome: 'errored' }
    });
    expect(outcome?.classification).toBe('INCONCLUSIVE');
  });

  it('advisory-severity assertions never become findings', () => {
    const outcome = classifyFailure({
      testCase: makeCase(),
      operation: makeOp(),
      failedAssertion: { assertion: { type: 'not-status', description: 'd', severity: 'warning' }, outcome: 'failed' }
    });
    expect(outcome).toBeNull();
  });

  it('5xx on valid requests is SUSPECTED until reproduced', () => {
    const outcome = classifyFailure({
      testCase: makeCase({ kind: 'positive' }),
      operation: makeOp(),
      failedAssertion: failedAssertion('status-in', 'status:200'),
      responseStatus: 500
    });
    expect(outcome?.category).toBe('unexpected_server_error');
    expect(outcome?.classification).toBe('SUSPECTED');
  });
});

describe('fingerprints and deduplication', () => {
  it('stable for the same semantic defect, distinct for different subjects', () => {
    const a = findingFingerprint('validation_gap', 'POST', '/users', 'request.body.email.format');
    const b = findingFingerprint('validation_gap', 'POST', '/users', 'request.body.email.format');
    const c = findingFingerprint('validation_gap', 'POST', '/users', 'request.body.name.minLength');
    const d = findingFingerprint('validation_gap', 'PATCH', '/users', 'request.body.email.format');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
  });
});

describe('failure minimizer', () => {
  it('shrinks a failing payload to the minimal failing form', async () => {
    const op = makeOp({
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { type: 'object', required: ['a'], properties: { a: { type: 'number' }, b: { type: 'string' }, c: { type: 'object' } } }
          }
        }
      }
    });
    const testCase = makeCase();
    // Fails only while BOTH optional fields b and c are present.
    const isFailing = async (candidate: TestCase): Promise<boolean> => {
      const body = candidate.request.body as Record<string, unknown> | undefined;
      return body !== undefined && body['b'] !== undefined && body['c'] !== undefined;
    };
    const minimized = await minimizeTestCase(testCase, op, isFailing);
    expect(minimized).toBeDefined();
    const body = minimized?.request.body as Record<string, unknown>;
    expect(body['b']).toBe('x');
    expect(body['a']).toBe(1); // untouched (required, not involved in failure)
  });

  it('returns undefined when the case does not fail', async () => {
    const minimized = await minimizeTestCase(makeCase(), makeOp(), async () => false);
    expect(minimized).toBeUndefined();
  });
});

describe('regression artifacts', () => {
  it('builds a self-contained case with setup steps and placeholders', async () => {
    const spec = await parseSpecification(resolve(import.meta.dirname, '../../fixtures/defective-api/openapi.yaml'));
    const knowledge = buildApiKnowledge(spec);
    const finding = {
      id: 'finding-001',
      fingerprint: 'abc123',
      category: 'persistence_failure' as const,
      classification: 'CONFIRMED' as const,
      operation: { operationId: 'getUser', method: 'GET' as const, path: '/api/users/{id}' },
      subject: 'assertion:persistence-equals',
      summary: 's',
      expected: 'e',
      actual: 'a',
      severity: 'major' as const,
      confidence: 0.95,
      observations: [],
      firstSeenAt: '',
      lastSeenAt: '',
      reproduction: { status: 'reproduced' as const, attempts: 1 }
    };
    const testCase = makeCase({
      kind: 'workflow',
      operationId: 'getUser',
      request: { method: 'GET', path: '/api/users/{id}', pathParams: { id: '11111111-2222-3333-4444-555555555555' } },
      assertions: [
        { type: 'status-in', statuses: [200], description: 'status', severity: 'defect' },
        { type: 'persistence-equals', fields: { name: 'x-upd-1' }, description: 'updated values must persist (read after update: crud-users)', severity: 'defect' }
      ],
      workflow: { workflowId: 'crud-users', stepIndex: 3 }
    });

    const regression = buildRegressionCase(finding, testCase, knowledge, [
      { type: 'persistence-equals', fields: { name: 'x-upd-1' }, description: 'updated values must persist (read after update: crud-users)', severity: 'defect' }
    ]);
    expect(regression.setup.map((s) => s.method)).toEqual(['POST', 'PATCH']);
    expect(regression.request.pathParams?.['id']).toBe('{{setup.0.id}}');
    expect(regression.setup[1]?.body).toMatchObject({ name: 'x-upd-1' });
    expect(regression.assertions.some((a) => a.type === 'persistence-equals')).toBe(true);
    expect(regression.expectedDefect).toBe(true);

    const curl = toCurlScript(regression, 'http://127.0.0.1:5000', createRedactor());
    expect(curl).toContain('SETUP_ID');
    expect(curl).not.toContain('11111111-2222-3333-4444-555555555555');

    const tsExport = toTypeScriptExport(regression);
    expect(tsExport).toContain('export const regression');
    expect(tsExport).toContain('export async function check');
    expect(tsExport).not.toContain('11111111-2222-3333-4444-555555555555'.slice(0, 20));
  });

  it('curl scripts never inline secrets', () => {
    const redactor = createRedactor();
    redactor.registerSecrets('super-secret');
    const regression = {
      schemaVersion: '1' as const,
      name: 'x',
      finding: { fingerprint: 'f', category: 'c', operation: { method: 'POST', path: '/x' }, subject: 's', expected: 'e', actual: 'a', classification: 'CONFIRMED' },
      seed: 1,
      expectedDefect: true,
      replayable: true,
      setup: [],
      request: { method: 'POST', path: '/x', headers: { authorization: 'Bearer super-secret' }, body: { token: 'super-secret' } },
      assertions: []
    };
    const curl = toCurlScript(regression, 'http://127.0.0.1:5000', redactor);
    expect(curl).not.toContain('super-secret');
  });
});
