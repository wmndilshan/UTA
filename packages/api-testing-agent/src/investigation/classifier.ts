/**
 * Defect classification: separates application defects from testing
 * infrastructure failures using the assertion context.
 *
 * Classification policy (see docs/RESEARCH_AND_ARCHITECTURE.md):
 *  - CONFIRMED requires an authoritative basis (documented contract, RFC
 *    semantics for the method, or a documented invariant) plus reproducible
 *    evidence (the investigator confirms via reproduction).
 *  - Transport/environment problems are ENVIRONMENT_FAILURE, never defects.
 *  - Undocumented-constraint observations are INCONCLUSIVE, never defects.
 */

import type {
  ApiOperation,
  AssertionResult,
  DefectCategory,
  FindingClassification,
  TestCase
} from '../domain/models.js';
import type { FailureClass } from '../domain/models.js';

export interface ClassificationInput {
  testCase: TestCase;
  operation: ApiOperation;
  failedAssertion: AssertionResult;
  responseStatus?: number;
  transportFailure?: { classification: FailureClass; code: string };
}

export interface ClassifiedFinding {
  isDefectCandidate: boolean;
  category: DefectCategory | null;
  classification: FindingClassification;
  subject: string;
  summary: string;
  expected: string;
  actual: string;
  severity: 'critical' | 'major' | 'minor' | 'info';
}

const ENVIRONMENT_CLASSES: ReadonlySet<FailureClass> = new Set([
  'network-failure',
  'timeout',
  'dns-failure',
  'tls-failure',
  'response-too-large',
  'network-policy',
  'blocked-redirect',
  'budget-exhausted',
  'aborted'
]);

export function classifyFailure(input: ClassificationInput): ClassifiedFinding | null {
  const { testCase, operation, failedAssertion, responseStatus, transportFailure } = input;
  const assertion = failedAssertion.assertion;

  // Transport-level problems are never application defects.
  if (transportFailure !== undefined) {
    if (ENVIRONMENT_CLASSES.has(transportFailure.classification)) {
      return {
        isDefectCandidate: false,
        category: null,
        classification: 'ENVIRONMENT_FAILURE',
        subject: `transport:${transportFailure.classification}`,
        summary: `environment/transport failure during ${operation.method} ${operation.path}`,
        expected: 'reachable target',
        actual: transportFailure.classification,
        severity: 'info'
      };
    }
    if (transportFailure.classification === 'authentication-failure') {
      return {
        isDefectCandidate: false,
        category: null,
        classification: 'ENVIRONMENT_FAILURE',
        subject: 'credentials',
        summary: 'configured credentials were rejected; not an application defect',
        expected: 'valid credentials',
        actual: 'rejected',
        severity: 'info'
      };
    }
    return {
      isDefectCandidate: false,
      category: null,
      classification: 'AGENT_FAILURE',
      subject: 'agent',
      summary: `agent failure: ${transportFailure.classification}`,
      expected: '-',
      actual: transportFailure.classification,
      severity: 'info'
    };
  }

  // Advisory assertions never create defect findings.
  if (assertion.severity !== 'defect') {
    return null;
  }

  const subject = failedAssertion.subject ?? deriveSubject(testCase, assertion.type);

  switch (assertion.type) {
    case 'status-in': {
      // Constraint-violation negatives expect a 4xx rejection. Accepting the violation (2xx)
      // is a validation gap; a 5xx is an unhandled server error, never a valid rejection.
      const rejectionExpected = assertion.statuses !== undefined && assertion.statuses.length > 0
        && assertion.statuses.every((status) => status >= 400 && status < 500)
        && (testCase.kind === 'negative' || testCase.kind === 'boundary');
      if (rejectionExpected) {
        if (responseStatus !== undefined && responseStatus >= 500) {
          return candidate('unexpected_server_error', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
        }
        if (!(testCase.violation?.documented ?? false)) {
          return candidate('validation_gap', 'INCONCLUSIVE', subject, summaryFor(input), failedAssertion, 'info');
        }
        return candidate('validation_gap', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
      }
      // The API listed this record itself. Suspected until the investigator reproduces it: it may have been deleted in between.
      if (testCase.meta?.['listedRecord'] === true && (responseStatus === 404 || responseStatus === 410)) {
        return candidate('data_integrity', 'SUSPECTED', subject, `${operation.method} ${operation.path} answered ${responseStatus} for a record its own listing returned`, failedAssertion, 'major');
      }
      // Valid request received an undocumented status.
      if (responseStatus !== undefined && responseStatus >= 500) {
        return candidate('unexpected_server_error', 'SUSPECTED', subject, summaryFor(input), failedAssertion, 'major');
      }
      if (responseStatus !== undefined && responseStatus >= 400) {
        return candidate('contract_violation', 'INCONCLUSIVE', subject, summaryFor(input), failedAssertion, 'minor');
      }
      // Documented-status mismatch (e.g. documented 204, got 200).
      return candidate('incorrect_status', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'not-status': {
      if (testCase.kind === 'auth') {
        // Anonymous or unauthorized access succeeded on a secured operation.
        return candidate('authorization_contract_violation', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'critical');
      }
      const documented = testCase.violation?.documented ?? false;
      if (!documented) {
        return candidate('validation_gap', 'INCONCLUSIVE', subject, summaryFor(input), failedAssertion, 'info');
      }
      return candidate('validation_gap', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'schema-valid': {
      if (failedAssertion.outcome === 'errored') {
        return candidate('contract_violation', 'INCONCLUSIVE', subject, summaryFor(input), failedAssertion, 'minor');
      }
      return candidate('contract_violation', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'content-type': {
      return candidate('contract_violation', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'minor');
    }
    case 'invariant': {
      if (failedAssertion.outcome === 'errored') {
        return candidate('incorrect_calculation', 'INCONCLUSIVE', subject, summaryFor(input), failedAssertion, 'minor');
      }
      return candidate('incorrect_calculation', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'critical');
    }
    case 'persistence-equals': {
      return candidate('persistence_failure', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'resource-gone': {
      return candidate('state_transition_failure', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'idempotent-same-id': {
      return candidate('data_integrity', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'sorted-monotonic': {
      return candidate('incorrect_sort', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'pagination-no-duplicates': {
      return candidate('pagination_inaccuracy', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    case 'pagination-completeness': {
      // Soft contract basis: created resource should appear in the listing.
      return candidate('data_integrity', 'SUSPECTED', subject, summaryFor(input), failedAssertion, 'minor');
    }
    case 'field-equals': {
      return candidate('persistence_failure', 'CONFIRMED', subject, summaryFor(input), failedAssertion, 'major');
    }
    default: {
      return candidate('contract_violation', 'INCONCLUSIVE', subject, summaryFor(input), failedAssertion, 'minor');
    }
  }
}

function candidate(
  category: DefectCategory,
  classification: FindingClassification,
  subject: string,
  summary: string,
  assertion: AssertionResult,
  severity: ClassifiedFinding['severity']
): ClassifiedFinding {
  return {
    isDefectCandidate: classification === 'CONFIRMED' || classification === 'SUSPECTED',
    category,
    classification,
    subject,
    summary,
    expected: assertion.expected ?? assertion.assertion.description,
    actual: assertion.actual ?? assertion.message ?? 'unknown',
    severity
  };
}

/** One line a developer can act on: what was sent, what came back, what was expected. */
function summaryFor(input: ClassificationInput): string {
  const { operation, failedAssertion, testCase, responseStatus } = input;
  const call = `${operation.method} ${operation.path}`;
  const violation = testCase.violation;
  if (violation !== undefined && responseStatus !== undefined) {
    return `${call} answered ${responseStatus} to an invalid ${violation.field}${sentValue(testCase, violation.field)} (${violation.kind}); expected a 4xx rejection`;
  }
  return `${call}${responseStatus !== undefined ? ` answered ${responseStatus}` : ''}: ${failedAssertion.message ?? failedAssertion.assertion.description}`;
}

/** The generated value at "query.limit" / "body.customer.email". Headers are left out: they can carry credentials. */
function sentValue(testCase: TestCase, field: string): string {
  const [location, ...path] = field.split('.');
  const source = location === 'query' ? testCase.request.query : location === 'body' ? testCase.request.body : undefined;
  let value: unknown = source;
  for (const key of path) value = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  if (path.length === 0 || value === undefined) return '';
  const text = JSON.stringify(value);
  return ` = ${text.length > 60 ? `${text.slice(0, 57)}...` : text}`;
}

function deriveSubject(testCase: TestCase, assertionType: string): string {
  if (testCase.violation !== undefined) {
    return `request.${testCase.violation.field}.${testCase.violation.kind}`;
  }
  return `assertion:${assertionType}`;
}
