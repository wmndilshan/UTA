/**
 * Per-request oracle evaluation: runs the standard assertions attached to a
 * test case (status, schema, content type, response-scoped invariants)
 * against a captured response.
 */

import type { ApiOperation, AssertionResult, CapturedResponse, TestCase } from '../domain/models.js';
import { checkStatusAssertion } from './statusOracle.js';
import { checkContentType, responseSchemaForStatus } from './contractOracle.js';
import { validateJsonSchema } from './schemaValidator.js';
import { evaluateInvariant } from './businessOracle.js';
import type { JsonSchema } from '../domain/models.js';

export function evaluateAssertions(
  testCase: TestCase,
  operation: ApiOperation,
  response: CapturedResponse
): AssertionResult[] {
  const results: AssertionResult[] = [];
  for (const assertion of testCase.assertions) {
    switch (assertion.type) {
      case 'status-in':
      case 'not-status': {
        const outcome = checkStatusAssertion(assertion, response);
        results.push({
          assertion,
          outcome: outcome.passed ? 'passed' : 'failed',
          message: outcome.message,
          expected: outcome.expected,
          actual: outcome.actual,
          subject:
            testCase.violation !== undefined
              ? `request.${testCase.violation.field}.${testCase.violation.kind}`
              : assertion.type === 'status-in'
                ? `status:${outcome.expected}`
                : `forbidden-status:${outcome.expected}`
        });
        break;
      }
      case 'schema-valid': {
        const documented = responseSchemaForStatus(operation, response.status);
        if (documented === undefined || documented.schema === undefined) {
          results.push({
            assertion,
            outcome: 'skipped',
            message: `no documented response schema for status ${response.status}`,
            subject: `schema:${response.status}`
          });
          break;
        }
        const parsed = parseBody(response);
        if (parsed === undefined) {
          results.push({
            assertion,
            outcome: 'failed',
            message: 'response body is not valid JSON but the contract documents a JSON schema',
            expected: 'JSON body conforming to the documented schema',
            actual: (response.bodyText ?? '').slice(0, 80),
            subject: `schema:${response.status}:body`
          });
          break;
        }
        const validation = validateJsonSchema(parsed, documented.schema as JsonSchema);
        if (validation.valid) {
          results.push({ assertion, outcome: 'passed', message: `response conforms to the documented schema (${validation.checkedFormats.length} formats checked)`, subject: `schema:${response.status}` });
        } else {
          const first = validation.issues[0];
          results.push({
            assertion,
            outcome: 'failed',
            message: `schema violation at ${first?.instancePath || "/"}: ${first?.message ?? 'response does not conform'}`,
            expected: first?.expected,
            actual: first?.actual,
            subject: `schema:${response.status}:${first?.instancePath ?? ''}:${first?.keyword ?? ''}`
          });
        }
        break;
      }
      case 'content-type': {
        const outcome = checkContentType(operation, response);
        results.push({
          assertion,
          outcome: outcome.ok ? 'passed' : 'failed',
          message: outcome.message,
          expected: 'documented media type',
          actual: response.contentType,
          subject: `content-type:${response.status}`
        });
        break;
      }
      case 'invariant': {
        const parsed = parseBody(response);
        const sent = typeof testCase.request.body === 'object' && testCase.request.body !== null ? (testCase.request.body as Record<string, unknown>) : {};
        const responseRecord = parsed !== undefined && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
        const context = { ...responseRecord, request: sent };
        const evaluation = evaluateInvariant(assertion.invariant ?? assertion.description, context);
        if (evaluation.error !== undefined && !isBooleanNeutral(evaluation)) {
          results.push({
            assertion,
            outcome: 'errored',
            message: `invariant could not be evaluated: ${evaluation.error}`,
            subject: `invariant:${assertion.invariant ?? ''}`
          });
          break;
        }
        results.push({
          assertion,
          outcome: evaluation.satisfied ? 'passed' : 'failed',
          message: evaluation.satisfied ? 'invariant holds' : `invariant violated: ${assertion.invariant ?? assertion.description}`,
          expected: assertion.invariant,
          actual: evaluation.satisfied ? 'holds' : 'violated',
          subject: `invariant:${assertion.invariant ?? assertion.description}`
        });
        break;
      }
      case 'sorted-monotonic': {
        const sortKey = assertion.fields?.['sortKey'] as string | undefined;
        const order = (assertion.fields?.['order'] as string | undefined) ?? 'asc';
        const parsed = parseBody(response);
        const items = extractListItems(parsed);
        if (sortKey === undefined || items === undefined || items.length < 2) {
          results.push({
            assertion,
            outcome: 'skipped',
            message: 'not enough items or no sort key to verify ordering',
            subject: `sort:${String(sortKey)}`
          });
          break;
        }
        const values: unknown[] = items.map((item) => (item !== null && typeof item === 'object' ? (item as Record<string, unknown>)[sortKey] : undefined));
        if (values.some((v) => v === undefined)) {
          results.push({
            assertion,
            outcome: 'skipped',
            message: `sort key '${sortKey}' is not present on all items`,
            subject: `sort:${sortKey}`
          });
          break;
        }
        const allNumbers = values.every((v) => typeof v === 'number' && !Number.isNaN(v));
        const comparable = allNumbers ? (values as number[]) : values.map((v) => (v === null ? '' : String(v)));
        let monotonic = true;
        for (let i = 1; i < comparable.length; i++) {
          const prev = comparable[i - 1] as number | string;
          const current = comparable[i] as number | string;
          if (order === 'asc' ? current < prev : current > prev) {
            monotonic = false;
            break;
          }
        }
        results.push({
          assertion,
          outcome: monotonic ? 'passed' : 'failed',
          message: monotonic
            ? `items are sorted by '${sortKey}' (${order})`
            : `items are NOT sorted by '${sortKey}' (${order})`,
          expected: `monotonic ${order} by ${sortKey}`,
          actual: monotonic ? 'sorted' : 'out of order',
          subject: `sort:${sortKey}:${order}`
        });
        break;
      }
      case 'persistence-equals':
      case 'field-equals':
      case 'pagination-no-duplicates':
      case 'pagination-completeness':
      case 'idempotent-same-id':
      case 'resource-gone':
      case 'json-path-exists': {
        // Evaluated by the workflow engine / consistency executors.
        results.push({ assertion, outcome: 'skipped', message: 'evaluated by the owning executor' });
        break;
      }
    }
  }
  return results;
}

function parseBody(response: CapturedResponse): unknown {
  if (response.bodyText === undefined || response.bodyText.length === 0) return undefined;
  try {
    return JSON.parse(response.bodyText);
  } catch {
    return undefined;
  }
}

function extractListItems(body: unknown): unknown[] | undefined {
  if (body === undefined) return undefined;
  if (Array.isArray(body)) return body;
  if (typeof body === 'object' && body !== null) {
    const record = body as Record<string, unknown>;
    for (const key of ['items', 'data', 'results', 'records']) {
      const value = record[key];
      if (Array.isArray(value)) return value;
    }
  }
  return undefined;
}

function isBooleanNeutral(evaluation: { satisfied: boolean; error?: string }): boolean {
  // A false result without error is a legitimate boolean outcome (no issue).
  return evaluation.error === undefined;
}

/** Build the standard positive-case assertions for an operation. */
export function positiveAssertions(operation: ApiOperation, opts?: { allowNotFound?: boolean }): TestCase['assertions'] {
  const assertions: TestCase['assertions'] = [];
  const successStatuses = documentedSuccess(operation);
  if (successStatuses.length > 0) {
    const statuses = opts?.allowNotFound ? [...successStatuses, 404] : successStatuses;
    assertions.push({
      type: 'status-in',
      statuses,
      description: `status must be a documented success status${opts?.allowNotFound ? ' (or 404 for synthetic identifiers)' : ''}`,
      severity: 'defect'
    });
  } else {
    assertions.push({
      type: 'status-in',
      statuses: [],
      description: 'no documented success statuses: status observed only',
      severity: 'info'
    });
  }
  assertions.push({
    type: 'schema-valid',
    description: 'response body must conform to the documented schema for the returned status',
    severity: 'defect'
  });
  assertions.push({
    type: 'content-type',
    description: 'response content type must match the documented media type',
    severity: 'defect'
  });
  for (const invariant of operation.invariants.filter((inv) => inv.scope === 'response')) {
    assertions.push({
      type: 'invariant',
      invariant: invariant.expression,
      description: `documented invariant: ${invariant.name ?? invariant.expression}`,
      severity: invariant.severity === 'warning' ? 'warning' : 'defect'
    });
  }
  return assertions;
}

/** Build negative-case assertions: documented violations must be rejected. */
export function negativeAssertions(documented: boolean): TestCase['assertions'] {
  if (!documented) {
    const forbidden = Array.from({ length: 30 }, (_, i) => 200 + i);
    return [
      {
        type: 'not-status',
        statuses: forbidden,
        description: 'undocumented constraint: rejection preferred (advisory, never a defect finding)',
        severity: 'warning'
      }
    ];
  }
  // A documented constraint violation must be rejected as a client error (4xx).
  // A 5xx is a server crash, not a rejection: it fails this assertion and is reported
  // as unexpected_server_error instead of being mistaken for correct rejection.
  const clientErrors = Array.from({ length: 100 }, (_, i) => 400 + i);
  return [
    {
      type: 'status-in',
      statuses: clientErrors,
      description: 'documented constraint violation must be rejected with a 4xx status (a 5xx server error is not a rejection)',
      severity: 'defect'
    }
  ];
}

function documentedSuccess(operation: ApiOperation): number[] {
  const success: number[] = [];
  for (const key of Object.keys(operation.responses)) {
    const direct = /^(\d{3})$/.exec(key);
    if (direct !== null) {
      const code = Number(direct[1]);
      if (code >= 200 && code < 300) success.push(code);
      continue;
    }
    if (key === '2XX') {
      for (let code = 200; code < 300; code++) success.push(code);
    }
  }
  return [...new Set(success)];
}
