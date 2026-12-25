/**
 * Test-case executor: budget-guarded, rate-limited, authenticated HTTP
 * execution with redacted evidence capture and oracle evaluation.
 */

import type {
  ApiOperation,
  CapturedResponse,
  FailureClass,
  PlannedRequest,
  TestCase,
  TestCaseResult
} from '../domain/models.js';
import type { AgentEvent } from '../domain/events.js';
import type { Redactor } from '../domain/redaction.js';
import type { HttpClient, HttpExecOptions, HttpOutcome } from '../execution/httpClient.js';
import type { RateLimiter } from '../execution/rateLimiter.js';
import { DEFAULT_RETRY_POLICY, jitter, shouldRetry, type RetryPolicyConfig } from '../execution/retryPolicy.js';
import { buildRequest, type BuiltRequest } from '../execution/requestBuilder.js';
import type { AuthManager } from '../authentication/tokenLifecycle.js';
import type { BudgetManager } from './budgetManager.js';
import type { Rng } from '../generation/rng.js';
import { createRng, hashString } from '../generation/rng.js';
import { evaluateAssertions } from '../oracles/evaluate.js';

export interface ExecutorContext {
  runId: string;
  baseUrl: string;
  http: HttpClient;
  rateLimiter: RateLimiter;
  authManager: AuthManager;
  redactor: Redactor;
  budget: BudgetManager;
  emit: (event: AgentEvent) => void;
  execOptions: () => HttpExecOptions;
  retryConfig: RetryPolicyConfig;
  signal?: AbortSignal;
}

export interface ExecuteOptions {
  /** 'anonymous' sends no credentials; undefined uses the default profile. */
  authProfile?: string;
}

const HTTP_FAILURE_TO_CLASS: Record<string, FailureClass> = {
  'network-failure': 'network-failure',
  'dns-failure': 'dns-failure',
  'tls-failure': 'tls-failure',
  timeout: 'timeout',
  aborted: 'aborted',
  'response-too-large': 'response-too-large',
  'blocked-redirect': 'blocked-redirect',
  'budget-exhausted': 'budget-exhausted'
};

export async function executeTestCase(
  ctx: ExecutorContext,
  testCase: TestCase,
  operation: ApiOperation,
  opts: ExecuteOptions = {}
): Promise<TestCaseResult> {
  const startedAt = new Date().toISOString();

  if (!ctx.budget.canRunTestCase()) {
    return skippedResult(testCase, startedAt, 'budget-exhausted', 'Budget exhausted before test case execution');
  }
  ctx.budget.recordTestCase();

  const appliedProfile = opts.authProfile === 'anonymous' ? undefined : opts.authProfile ?? ctx.authManager.defaultProfileName();

  if (testCase.kind === 'positive' && operation.security.length > 0 && appliedProfile === undefined) {
    return skippedResult(testCase, startedAt, 'AUTH_REQUIRED', 'Positive test requires a configured authentication profile', 'authentication-failure');
  }

  let sendOutcome = await sendAuthenticated(ctx, testCase, operation, appliedProfile, 0);
  // One credential refresh on 401, then a single retry.
  if (
    sendOutcome.outcome.ok &&
    sendOutcome.outcome.result.status === 401 &&
    appliedProfile !== undefined &&
    sendOutcome.authApplied
  ) {
    ctx.authManager.invalidate(appliedProfile);
    sendOutcome = await sendAuthenticated(ctx, testCase, operation, appliedProfile, sendOutcome.retries);
  }

  const { outcome, retries } = sendOutcome;
  const finishedAt = new Date().toISOString();

  if (!outcome.ok) {
    const failure = outcome.failure;
    const classification = HTTP_FAILURE_TO_CLASS[failure.kind] ?? 'network-failure';
    return {
      testCaseId: testCase.id,
      operationId: testCase.operationId,
      status: failure.kind === 'aborted' || failure.kind === 'budget-exhausted' ? 'blocked' : 'errored',
      assertions: [],
      error: {
        code: failure.code,
        message: ctx.redactor.redactText(failure.message),
        classification
      },
      startedAt,
      finishedAt,
      attempts: retries + 1
    };
  }

  const response = captureResponse(ctx, testCase, operation, outcome.result, buildRequestForCapture(ctx, testCase));
  ctx.emit({
    type: 'request.completed',
    at: finishedAt,
    runId: ctx.runId,
    data: {
      testCaseId: testCase.id,
      method: operation.method,
      path: operation.path,
      status: response.status,
      elapsedMs: response.elapsedMs,
      bytes: response.bytes
    }
  });

  const assertionResults = evaluateAssertions(testCase, operation, response);
  for (const result of assertionResults) {
    if (result.outcome === 'failed') {
      ctx.emit({
        type: 'assertion.completed',
        at: new Date().toISOString(),
        runId: ctx.runId,
        data: {
          testCaseId: testCase.id,
          assertion: result.assertion.type,
          outcome: result.outcome,
          message: ctx.redactor.redactText(result.message ?? ''),
          subject: result.subject
        }
      });
    }
  }

  const hasDefectFailure = assertionResults.some((r) => r.outcome === 'failed' && r.assertion.severity === 'defect');
  const hasError = assertionResults.some((r) => r.outcome === 'errored');
  const status: TestCaseResult['status'] = hasDefectFailure ? 'failed' : hasError ? 'errored' : 'passed';

  return {
    testCaseId: testCase.id,
    operationId: testCase.operationId,
    status,
    response,
    assertions: assertionResults,
    startedAt,
    finishedAt,
    attempts: retries + 1
  };
}

interface AuthenticatedSend {
  outcome: HttpOutcome;
  retries: number;
  authApplied: boolean;
}

async function sendAuthenticated(
  ctx: ExecutorContext,
  testCase: TestCase,
  operation: ApiOperation,
  profile: string | undefined,
  priorRetries: number
): Promise<AuthenticatedSend> {
  const headers: Record<string, string> = { ...(testCase.request.headers ?? {}) };
  const query: Record<string, string | number | boolean | undefined> = { ...(testCase.request.query ?? {}) };
  let authApplied = false;

  if (profile !== undefined && ctx.authManager.hasProfile(profile)) {
    const auth = await ctx.authManager.apply(profile);
    authApplied = true;
    for (const [key, value] of Object.entries(auth.headers)) {
      headers[key] = value;
    }
    if (auth.query !== undefined) {
      for (const [key, value] of Object.entries(auth.query)) {
        query[key] = value;
      }
    }
  }

  // Idempotency mechanism enables safe POST retries.
  const hasIdempotencyKey =
    operation.idempotency !== undefined &&
    (testCase.kind === 'positive' || testCase.kind === 'workflow' || testCase.kind === 'property');
  if (hasIdempotencyKey && operation.idempotency !== undefined) {
    // Only set a per-case key when the test case did not bring its own
    // (workflow idempotency steps deliberately reuse one key).
    const existingHeader = Object.keys(headers).find(
      (key) => key.toLowerCase() === operation.idempotency?.header.toLowerCase()
    );
    if (existingHeader === undefined) {
      headers[operation.idempotency.header] = `idem-${hashString(`${testCase.seed}:${testCase.id}`).toString(16)}`;
    }
  }

  const planned: PlannedRequest = {
    method: testCase.request.method,
    path: testCase.request.path,
    pathParams: testCase.request.pathParams,
    query,
    headers,
    body: testCase.request.body,
    contentType: testCase.request.contentType
  };
  const built = buildRequest(ctx.baseUrl, planned);
  const rng: Rng = createRng(hashString(`${testCase.seed}:${testCase.id}`));

  let attempt = 0;
  let retries = priorRetries;
  while (true) {
    if (!ctx.budget.canMakeRequest()) {
      return {
        outcome: { ok: false, failure: { kind: 'budget-exhausted', code: 'BUDGET', message: 'Request budget exhausted' } },
        retries,
        authApplied
      };
    }
    await ctx.rateLimiter.acquire();
    const outcome = await ctx.http.request(built, {
      ...ctx.execOptions(),
      signal: ctx.signal,
      onRequest: () => ctx.budget.recordRequest()
    });
    if (outcome.ok) {
      ctx.budget.addResponseBytes(outcome.result.bytes);
    }
    const status = outcome.ok ? outcome.result.status : undefined;
    const failure = outcome.ok ? undefined : outcome.failure;
    const retryAfterHeader = outcome.ok ? outcome.result.headers['retry-after'] : undefined;
    const decision = shouldRetry(
      { method: operation.method, attempt, status, failure, retryAfterHeader, hasIdempotencyKey: hasIdempotencyKey ?? false },
      ctx.retryConfig
    );
    if (!decision.retry) {
      return { outcome, retries, authApplied };
    }
    if (!ctx.budget.canRetry()) {
      return { outcome, retries, authApplied };
    }
    ctx.budget.recordRetry();
    attempt += 1;
    retries += 1;
    const delay = jitter(decision.delayMs, 0.2, () => rng.next());
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
  }
}

function buildRequestForCapture(ctx: ExecutorContext, testCase: TestCase): BuiltRequest {
  // Rebuild for evidence capture (headers redacted later).
  return buildRequest(ctx.baseUrl, {
    method: testCase.request.method,
    path: testCase.request.path,
    pathParams: testCase.request.pathParams,
    query: testCase.request.query,
    headers: testCase.request.headers ?? {},
    body: testCase.request.body,
    contentType: testCase.request.contentType
  });
}

export interface HttpResultLike {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyText?: string;
  bytes: number;
  elapsedMs: number;
  finalUrl: string;
  redirects: string[];
}

function captureResponse(
  ctx: ExecutorContext,
  testCase: TestCase,
  _operation: ApiOperation,
  result: HttpResultLike,
  built: BuiltRequest
): CapturedResponse {
  const redactor = ctx.redactor;
  const bodyText = result.bodyText !== undefined ? redactor.redactText(result.bodyText) : undefined;
  let body: unknown;
  if (bodyText !== undefined && bodyText.length > 0) {
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = undefined;
    }
  }
  return {
    status: result.status,
    statusText: result.statusText,
    headers: redactor.redactHeaders(result.headers),
    bodyText,
    body,
    contentType: result.headers['content-type'],
    bytes: result.bytes,
    elapsedMs: result.elapsedMs,
    request: {
      method: built.method,
      url: redactor.redactText(result.finalUrl),
      headers: redactor.redactHeaders(built.headers),
      body: testCase.request.body !== undefined ? redactor.redactJsonValue(testCase.request.body) : undefined,
      bodyText: typeof testCase.request.body === 'string' ? redactor.redactText(testCase.request.body) : undefined
    },
    redirects: result.redirects.map((r) => redactor.redactText(r)),
    redacted: true
  };
}

function skippedResult(testCase: TestCase, startedAt: string, code: string, message: string, classification: FailureClass = 'budget-exhausted'): TestCaseResult {
  return {
    testCaseId: testCase.id,
    operationId: testCase.operationId,
    status: 'skipped',
    assertions: [],
    error: { code, message, classification },
    startedAt,
    finishedAt: new Date().toISOString(),
    attempts: 0
  };
}

export { DEFAULT_RETRY_POLICY };
