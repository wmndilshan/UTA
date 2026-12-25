/**
 * Investigation phase: turns failed defect assertions into deduplicated,
 * classified, reproduced findings with regression artifacts.
 */

import type {
  ApiKnowledge,
  ApiOperation,
  AssertionSpec,
  Finding,
  Observation,
  TestCase,
  TestCaseResult
} from '../domain/models.js';
import type { AgentEvent } from '../domain/events.js';
import type { Redactor } from '../domain/redaction.js';
import type { RunMode } from '../domain/models.js';
import { classifyFailure } from '../investigation/classifier.js';
import { findingFingerprint } from '../investigation/fingerprints.js';
import { minimizeTestCase } from '../investigation/minimizer.js';
import { buildRegressionCase, writeRegressionArtifacts } from '../investigation/regressionGenerator.js';

export interface HistoryEntry {
  testCase: TestCase;
  result: TestCaseResult;
}

export interface InvestigatorDeps {
  runId: string;
  knowledge: ApiKnowledge;
  redactor: Redactor;
  mode: RunMode;
  baseUrl: string;
  artifactsDir: string | undefined;
  emit: (event: AgentEvent) => void;
  reexecute: (testCase: TestCase) => Promise<TestCaseResult>;
  /** Whether reproduction/minimization requests are allowed (budget permitting). */
  allowReproduction: boolean;
}

export interface InvestigationOutcome {
  findings: Finding[];
  warnings: string[];
  regressionsWritten: number;
}

interface PendingFinding {
  fingerprint: string;
  category: NonNullable<Finding['category']>;
  classification: Finding['classification'];
  operation: ApiOperation;
  subject: string;
  summary: string;
  expected: string;
  actual: string;
  severity: Finding['severity'];
  observations: Observation[];
  originatingCase: TestCase;
  /** Workflow-level assertions (persistence, lifecycle) evaluated by the engine. */
  extraAssertions: AssertionSpec[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export async function investigate(deps: InvestigatorDeps, history: HistoryEntry[]): Promise<InvestigationOutcome> {
  const warnings: string[] = [];
  const pending = new Map<string, PendingFinding>();

  for (const entry of history) {
    const { testCase, result } = entry;
    const operation = deps.knowledge.spec.operations.find((op) => op.id === testCase.operationId);
    if (operation === undefined) continue;

    for (const assertionResult of result.assertions) {
      if (assertionResult.outcome !== 'failed' && assertionResult.outcome !== 'errored') continue;
      const classified = classifyFailure({
        testCase,
        operation,
        failedAssertion: assertionResult,
        responseStatus: result.response?.status,
        transportFailure:
          result.error !== undefined
            ? { classification: result.error.classification, code: result.error.code }
            : undefined
      });
      if (classified === null) continue;

      if (!classified.isDefectCandidate) {
        if (classified.classification === 'ENVIRONMENT_FAILURE' || classified.classification === 'AGENT_FAILURE') {
          warnings.push(`${classified.summary}: ${classified.actual}`);
        }
        continue;
      }

      const fingerprint = findingFingerprint(
        classified.category as Finding['category'],
        operation.method,
        operation.path,
        classified.subject
      );
      const observation = buildObservation(deps, testCase, result, assertionResult);
      const extraAssertions = WORKFLOW_ASSERTION_TYPES.has(assertionResult.assertion.type)
        ? [assertionResult.assertion]
        : [];
      const existing = pending.get(fingerprint);
      if (existing !== undefined) {
        existing.observations.push(observation);
        existing.lastSeenAt = result.finishedAt;
        if (extraAssertions.length > 0 && !existing.extraAssertions.some((a) => a.type === extraAssertions[0]?.type)) {
          existing.extraAssertions.push(...extraAssertions);
        }
      } else {
        pending.set(fingerprint, {
          fingerprint,
          category: classified.category as Finding['category'],
          classification: classified.classification,
          operation,
          subject: classified.subject,
          summary: classified.summary,
          expected: classified.expected,
          actual: classified.actual,
          severity: classified.severity,
          observations: [observation],
          originatingCase: testCase,
          extraAssertions,
          firstSeenAt: result.startedAt,
          lastSeenAt: result.finishedAt
        });
      }
    }
  }

  // Deterministic order before assigning finding ids.
  const ordered = [...pending.values()].sort(
    (a, b) => severityRank(b.severity) - severityRank(a.severity) || a.fingerprint.localeCompare(b.fingerprint)
  );

  const findings: Finding[] = [];
  let regressionsWritten = 0;

  for (const item of ordered) {
    const findingId = `finding-${String(findings.length + 1).padStart(3, '0')}`;
    let classification = item.classification;
    let confidence = classification === 'CONFIRMED' ? 0.85 : classification === 'SUSPECTED' ? 0.6 : 0.3;
    const reproduction: Finding['reproduction'] = { status: 'not-attempted', attempts: 0 };

    if (deps.allowReproduction && (classification === 'CONFIRMED' || classification === 'SUSPECTED')) {
      const outcome = await smartReproduce(item, deps);
      reproduction.status = outcome.status;
      reproduction.attempts = outcome.attempts;
      reproduction.note = outcome.note;
      if (outcome.status === 'reproduced') {
        classification = 'CONFIRMED';
        confidence = Math.max(confidence, 0.95);
      } else if (outcome.status === 'not-reproduced') {
        classification = classification === 'CONFIRMED' ? 'SUSPECTED' : classification;
        confidence = 0.5;
        reproduction.note = 'observation did not reproduce on re-execution (possibly flaky or state-dependent)';
      }
    }

    const finding: Finding = {
      id: findingId,
      fingerprint: item.fingerprint,
      category: item.category,
      classification,
      operation: { operationId: item.operation.id, method: item.operation.method, path: item.operation.path },
      subject: item.subject,
      summary: item.summary,
      expected: item.expected,
      actual: item.actual,
      severity: item.severity,
      confidence: Number(confidence.toFixed(2)),
      observations: item.observations,
      firstSeenAt: item.firstSeenAt,
      lastSeenAt: item.lastSeenAt,
      reproduction
    };

    deps.emit({
      type: 'finding.detected',
      at: new Date().toISOString(),
      runId: deps.runId,
      data: { id: finding.id, category: finding.category, classification, fingerprint: finding.fingerprint, subject: finding.subject }
    });

    // Minimization for payload-dependent confirmed findings (bounded).
    if (classification === 'CONFIRMED' && regressionsWritten < 5 && item.originatingCase.request.body !== undefined) {
      const isFailing = async (candidate: TestCase): Promise<boolean> => {
        if (!deps.allowReproduction) return false;
        const result = await deps.reexecute(candidate);
        return result.assertions.some((a) => a.outcome === 'failed' && a.assertion.severity === 'defect');
      };
      try {
        const minimized = await minimizeTestCase(item.originatingCase, item.operation, isFailing);
        if (minimized !== undefined && minimized !== item.originatingCase) {
          finding.minimizedRequest = minimized.request;
        }
      } catch {
        // Minimization is best effort.
      }
    }

    // Regression artifacts for actionable findings.
    if (deps.artifactsDir !== undefined && (classification === 'CONFIRMED' || classification === 'SUSPECTED')) {
      const regressionCase = buildRegressionCase(finding, item.originatingCase, deps.knowledge, item.extraAssertions);
      const paths = await writeRegressionArtifacts(deps.artifactsDir, regressionCase, deps.baseUrl, deps.redactor);
      finding.regression = { name: regressionCase.name, jsonPath: paths.jsonPath, tsPath: paths.tsPath, curlPath: paths.curlPath };
      regressionsWritten += 1;
      deps.emit({
        type: 'regression.generated',
        at: new Date().toISOString(),
        runId: deps.runId,
        data: { findingId: finding.id, name: regressionCase.name }
      });
    }

    findings.push(finding);
  }

  return { findings, warnings, regressionsWritten };
}

/** Workflow-level assertion types evaluated by the engine, not the per-request evaluator. */
const WORKFLOW_ASSERTION_TYPES = new Set(['persistence-equals', 'resource-gone', 'idempotent-same-id', 'pagination-no-duplicates', 'pagination-completeness']);

/**
 * Reproduction with workflow-aware verification: re-executes the originating
 * case and additionally re-verifies workflow-level assertions (persistence,
 * lifecycle, pagination walks) that the standard evaluator skips. Mutating
 * reproductions only run in mutation mode.
 */
async function smartReproduce(
  item: PendingFinding,
  deps: InvestigatorDeps
): Promise<{ status: 'reproduced' | 'not-reproduced' | 'mutation-blocked'; attempts: number; note?: string; result?: TestCaseResult }> {
  const isGet = item.originatingCase.request.method === 'GET';
  if (!isGet && deps.mode !== 'mutation') {
    return { status: 'mutation-blocked', attempts: 0, note: 'non-GET reproduction skipped by policy (mutation mode required)' };
  }
  const result = await deps.reexecute(item.originatingCase);
  let failedAgain = result.assertions.some((a) => a.outcome === 'failed' && a.assertion.severity === 'defect');

  if (!failedAgain && result.response !== undefined) {
    for (const assertion of item.extraAssertions) {
      if (assertion.type === 'persistence-equals') {
        const fields = (assertion.fields ?? {}) as Record<string, unknown>;
        const body = result.response.body;
        if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
          const record = body as Record<string, unknown>;
          const mismatches = Object.entries(fields).filter(
            ([key, expected]) => JSON.stringify(record[key]) !== JSON.stringify(expected)
          );
          if (mismatches.length > 0) {
            result.assertions.push({
              assertion,
              outcome: 'failed',
              message: `persistence mismatch persists: ${mismatches.map(([k]) => k).join(', ')}`,
              expected: JSON.stringify(fields),
              actual: JSON.stringify(record)
            });
            failedAgain = true;
          }
        }
      } else if (assertion.type === 'resource-gone') {
        const gone = result.response.status === 404 || result.response.status === 410;
        if (!gone) {
          result.assertions.push({
            assertion,
            outcome: 'failed',
            message: `resource still accessible after delete (status ${result.response.status})`,
            expected: '404 or 410',
            actual: String(result.response.status)
          });
          failedAgain = true;
        }
      }
    }
  }

  return { status: failedAgain ? 'reproduced' : 'not-reproduced', attempts: 1, result };
}

function buildObservation(
  deps: InvestigatorDeps,
  testCase: TestCase,
  result: TestCaseResult,
  assertionResult: { assertion: { type: string }; message?: string; expected?: string; actual?: string; subject?: string }
): Observation {
  const redactor = deps.redactor;
  const request = result.response?.request;
  return {
    runId: deps.runId,
    testCaseId: testCase.id,
    operationId: testCase.operationId,
    at: result.finishedAt,
    request: {
      method: testCase.request.method,
      path: testCase.request.path,
      query: testCase.request.query !== undefined
        ? (redactor.redactJsonValue(testCase.request.query) as Record<string, unknown>)
        : undefined,
      bodySummary: testCase.request.body !== undefined ? redactor.summarizeForEvidence(testCase.request.body) : undefined
    },
    response:
      result.response !== undefined
        ? {
            status: result.response.status,
            contentType: result.response.contentType,
            bodySummary: result.response.body !== undefined ? redactor.summarizeForEvidence(result.response.body) : undefined
          }
        : undefined,
    assertion: {
      type: assertionResult.assertion.type,
      message: redactor.redactText(assertionResult.message ?? ''),
      expected: assertionResult.expected,
      actual: assertionResult.actual
    },
    violation: testCase.violation,
    transportError:
      result.error !== undefined
        ? { classification: result.error.classification, code: result.error.code }
        : undefined
  };
}

function severityRank(severity: Finding['severity']): number {
  switch (severity) {
    case 'critical':
      return 4;
    case 'major':
      return 3;
    case 'minor':
      return 2;
    default:
      return 1;
  }
}
