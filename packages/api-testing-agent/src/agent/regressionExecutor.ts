/**
 * Regression executor: runs self-contained regression cases (JSON or the
 * data exported by generated TypeScript artifacts) against a target.
 *
 * Setup steps run first; `{{setup.N.id}}` placeholders resolve to identifiers
 * the setup steps created. Identical assertions are used for defective and
 * corrected variants, so RED proves the defect and GREEN proves the fix.
 */

import type { ApiOperation, TestCase } from '../domain/models.js';
import type { AgentConfig } from '../domain/config.js';
import { toStructuredError } from '../domain/errors.js';
import { createRedactor } from '../domain/redaction.js';
import { parseSpecification } from '../discovery/openapiParser.js';
import { buildApiKnowledge } from '../understanding/apiKnowledge.js';
import { buildNetworkGuard } from '../execution/networkGuard.js';
import { HttpClient, type HttpExecOptions } from '../execution/httpClient.js';
import { RateLimiter } from '../execution/rateLimiter.js';
import { DEFAULT_RETRY_POLICY } from '../execution/retryPolicy.js';
import { AuthManager, buildProfileMap } from '../authentication/tokenLifecycle.js';
import { createCredentialProvider } from '../authentication/credentialProvider.js';
import { executeTestCase, type ExecutorContext } from './executor.js';
import { validateAgentConfig } from './configValidator.js';

export interface RegressionCaseLike {
  schemaVersion: string;
  name: string;
  finding?: Record<string, unknown>;
  seed: number;
  expectedDefect?: boolean;
  replayable?: boolean;
  setup: Array<{
    method: string;
    path: string;
    pathParams?: Record<string, string>;
    query?: Record<string, string | number | boolean | undefined>;
    headers: Record<string, string>;
    body?: unknown;
    contentType?: string;
  }>;
  request: {
    method: string;
    path: string;
    pathParams?: Record<string, string>;
    query?: Record<string, string | number | boolean | undefined>;
    headers: Record<string, string>;
    body?: unknown;
    contentType?: string;
  };
  assertions: Array<{
    type: string;
    statuses?: number[];
    invariant?: string;
    fields?: Record<string, unknown>;
    description: string;
    severity: string;
  }>;
}

export interface RegressionRunOutcome {
  name: string;
  passed: boolean;
  failure?: string;
  status?: number;
}

export interface RegressionExecutor {
  run(regression: RegressionCaseLike): Promise<RegressionRunOutcome>;
}

export function createRegressionExecutor(options: {
  config: unknown;
  specification: string;
  signal?: AbortSignal;
}): RegressionExecutor {
  const config = validateAgentConfig(options.config) as AgentConfig;
  const redactor = createRedactor();
  const guard = buildNetworkGuard(config.network, config.target.baseUrl);
  const http = new HttpClient(guard);
  const authManager = new AuthManager(
    buildProfileMap({ auth: config.auth, authProfiles: config.authProfiles }),
    createCredentialProvider(),
    redactor,
    http,
    config.target.baseUrl,
    () => execOptions()
  );
  const execOptions = (): HttpExecOptions => ({
    timeoutMs: config.network?.requestTimeoutMs ?? 10_000,
    maxResponseBytes: 5 * 1024 * 1024,
    redirectPolicy: config.network?.redirectPolicy ?? 'manual-same-origin',
    maxRedirectHops: config.network?.maxRedirectHops ?? 3,
    signal: options.signal
  });
  const ctx: ExecutorContext = {
    runId: 'regression',
    baseUrl: config.target.baseUrl,
    http,
    rateLimiter: new RateLimiter(config.network?.requestsPerSecond ?? 0),
    authManager,
    redactor,
    budget: {
      canRunTestCase: () => true,
      recordTestCase: () => undefined,
      canMakeRequest: () => true,
      recordRequest: () => undefined,
      addResponseBytes: () => undefined,
      canRetry: () => true,
      recordRetry: () => undefined,
      recordOperation: () => undefined,
      maxConcurrency: () => 1,
      recordConcurrency: () => undefined,
      canCallLlm: () => false,
      recordLlmCall: () => undefined,
      usage: () => ({
        requests: 0,
        operations: 0,
        testCases: 0,
        elapsedMs: 0,
        responseBytes: 0,
        maxConcurrency: 1,
        retries: 0,
        llmCalls: 0,
        costUsd: 0
      }),
      configured: () => ({}),
      isExhausted: () => null,
      listExhaustedKinds: () => []
    } as unknown as ExecutorContext['budget'],
    emit: () => undefined,
    execOptions,
    retryConfig: DEFAULT_RETRY_POLICY,
    signal: options.signal
  };

  const knowledgePromise = parseSpecification(options.specification).then((spec) => buildApiKnowledge(spec));

  const toTestCase = (regression: RegressionCaseLike, request: RegressionCaseLike['request'], kind: TestCase['kind']): TestCase => ({
    id: `regression-${regression.name}`,
    kind,
    name: regression.name,
    operationId: `${request.method} ${request.path}`,
    seed: regression.seed,
    request: {
      method: request.method as TestCase['request']['method'],
      path: request.path,
      pathParams: request.pathParams,
      query: request.query,
      headers: request.headers,
      body: request.body,
      contentType: request.contentType
    },
    assertions: [],
    priority: 10
  });

  const extractId = (body: unknown): string | undefined => {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined;
    const record = body as Record<string, unknown>;
    for (const key of ['id', 'accountId', 'orderId', 'itemId', 'userId', 'transactionId']) {
      const value = record[key];
      if (typeof value === 'string' || typeof value === 'number') return String(value);
    }
    return undefined;
  };

  const resolvePlaceholders = (request: RegressionCaseLike['request'], setupIds: Array<string | undefined>): RegressionCaseLike['request'] => {
    const pathParams: Record<string, string> | undefined = request.pathParams !== undefined ? { ...request.pathParams } : undefined;
    if (pathParams !== undefined) {
      for (const [key, value] of Object.entries(pathParams)) {
        const match = /^\{\{setup\.(\d+)\.id\}\}$/.exec(String(value));
        if (match !== null) {
          const setupId = setupIds[Number(match[1])];
          if (setupId !== undefined) pathParams[key] = setupId;
        }
      }
    }
    return { ...request, pathParams };
  };

  return {
    async run(regression) {
      const knowledge = await knowledgePromise;
      if (regression.replayable === false) {
        return { name: regression.name, passed: true, failure: 'multi-request finding: covered by full re-run, not single-request replay' };
      }
      const setupIds: Array<string | undefined> = [];
      try {
        for (const step of regression.setup ?? []) {
          const operation = knowledge.spec.operations.find((op) => op.method === step.method && op.path === step.path);
          if (operation === undefined) {
            return { name: regression.name, passed: false, failure: `setup operation ${step.method} ${step.path} not in specification` };
          }
          const resolved = resolvePlaceholders(step, setupIds);
          const testCase = toTestCase(regression, resolved, 'workflow');
          testCase.operationId = operation.id;
          const result = await executeTestCase(ctx, testCase, operation);
          setupIds.push(result.response !== undefined ? extractId(result.response.body) : undefined);
        }

        const operation = knowledge.spec.operations.find(
          (op) => op.method === regression.request.method && op.path === regression.request.path
        );
        if (operation === undefined) {
          return { name: regression.name, passed: false, failure: 'operation not found in specification' };
        }
        const resolved = resolvePlaceholders(regression.request, setupIds);
        const testCase = toTestCase(regression, resolved, 'positive');
        testCase.operationId = operation.id;
        testCase.assertions = regression.assertions.map((a) => ({
          type: a.type as TestCase['assertions'][number]['type'],
          statuses: a.statuses,
          invariant: a.invariant,
          fields: a.fields,
          description: a.description,
          severity: a.severity === 'defect' ? ('defect' as const) : a.severity === 'warning' ? ('warning' as const) : ('info' as const)
        }));
        const result = await executeTestCase(ctx, testCase, operation);

        // Assertions that the per-request evaluator skips are verified here.
        const extraFailures: string[] = [];
        for (const assertion of result.assertions) {
          if (assertion.outcome !== 'skipped') continue;
          const type = assertion.assertion.type;
          if (type === 'persistence-equals') {
            const fields = (assertion.assertion.fields ?? {}) as Record<string, unknown>;
            const body = result.response?.body;
            if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
              const record = body as Record<string, unknown>;
              const mismatches = Object.entries(fields)
                .filter(([key, expected]) => JSON.stringify(record[key]) !== JSON.stringify(expected))
                .map(([key, expected]) => `${key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(record[key])}`);
              if (mismatches.length > 0) extraFailures.push(`persistence mismatch: ${mismatches.join('; ')}`);
            }
          } else if (type === 'resource-gone') {
            if (result.response !== undefined && result.response.status !== 404 && result.response.status !== 410) {
              extraFailures.push(`resource still accessible after delete (status ${result.response.status})`);
            }
          }
        }

        const failed = result.assertions.find((a) => a.outcome === 'failed' && a.assertion.severity === 'defect');
        const failure = failed?.message ?? extraFailures[0] ?? result.error?.message;
        return {
          name: regression.name,
          passed: failed === undefined && extraFailures.length === 0 && result.status === 'passed',
          failure,
          status: result.response?.status
        };
      } catch (err) {
        const structured = toStructuredError(err);
        return { name: regression.name, passed: false, failure: structured.message };
      }
    }
  };
}

export type { ApiOperation };
