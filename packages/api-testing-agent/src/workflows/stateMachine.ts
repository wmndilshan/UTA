/**
 * Workflow engine: runs WorkflowPlans step by step, resolving runtime
 * parameter bindings from prior responses, applying update mutations and
 * interpreting semantic verifications (persistence, lifecycle, invariants,
 * idempotency). Never invents identifiers: real ids come from responses.
 */

import type { ApiKnowledge, ApiOperation, AssertionResult, AssertionSpec, CapturedResponse, TestCase, TestCaseResult } from '../domain/models.js';
import type { StepVerification, WorkflowPlan, WorkflowStepPlan } from '../generation/workflowGenerator.js';
import type { Rng } from '../generation/rng.js';
import { deriveSeed } from '../generation/rng.js';
import { validateJsonSchema } from '../oracles/schemaValidator.js';
import { evaluateInvariant } from '../oracles/businessOracle.js';
import { positiveAssertions } from '../oracles/evaluate.js';
import { uuidV4, generateValidRequest } from '../generation/validData.js';

export interface CreatedResource {
  resource: string;
  pathTemplate: string;
  id: string;
  deleteOperationId?: string;
  deleted: boolean;
}

export interface WorkflowRunContext {
  createdResources: CreatedResource[];
  stepOutputs: Map<number, { response?: CapturedResponse; sentBody?: unknown }>;
}

export interface StepExecutionArgs {
  testCase: TestCase;
  operation: ApiOperation;
  step: WorkflowStepPlan;
  stepIndex: number;
  workflowContext: WorkflowRunContext;
}

export type StepExecutor = (args: StepExecutionArgs) => Promise<TestCaseResult>;

export interface WorkflowRunOutcome {
  plan: WorkflowPlan;
  status: 'completed' | 'failed' | 'aborted';
  stepResults: Array<{ step: WorkflowStepPlan; result?: TestCaseResult; blocked?: boolean }>;
  createdResources: CreatedResource[];
}

function extractByFields(body: unknown, fields: string[]): string | undefined {
  for (const field of fields) {
    const value = field
      .split('.')
      .filter(Boolean)
      .reduce<unknown>((current, segment) => {
        if (current !== null && typeof current === 'object') {
          if (Array.isArray(current)) {
            const index = Number(segment);
            return Number.isInteger(index) ? current[index] : undefined;
          }
          return (current as Record<string, unknown>)[segment];
        }
        return undefined;
      }, body);
    if (value !== undefined && value !== null && (typeof value === 'string' || typeof value === 'number')) {
      return String(value);
    }
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

function extractItems(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  const record = asRecord(body);
  if (record === undefined) return [];
  for (const key of ['items', 'data', 'results', 'records']) {
    const value = record[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function findIdInItem(item: unknown): string | undefined {
  const record = asRecord(item);
  if (record === undefined) return undefined;
  if (record['id'] !== undefined) return String(record['id']);
  for (const [key, value] of Object.entries(record)) {
    if (/(^|_)id$/i.test(key) && (typeof value === 'string' || typeof value === 'number')) {
      return String(value);
    }
  }
  return undefined;
}

export class WorkflowEngine {
  constructor(
    private readonly knowledge: ApiKnowledge,
    private readonly executeStep: StepExecutor
  ) {}

  async run(plan: WorkflowPlan, baseSeed: number, rng: Rng): Promise<WorkflowRunOutcome> {
    const context: WorkflowRunContext = { createdResources: [], stepOutputs: new Map() };
    const stepResults: WorkflowRunOutcome['stepResults'] = [];
    const byId = new Map(this.knowledge.spec.operations.map((op) => [op.id, op]));
    let failed = false;
    let blocked = false;

    for (let index = 0; index < plan.steps.length; index++) {
      const step = plan.steps[index] as WorkflowStepPlan;
      const operation = byId.get(step.operationId);

      if (operation === undefined) {
        stepResults.push({ step, blocked: true });
        blocked = true;
        continue;
      }

      // Resolve runtime parameter bindings from prior responses.
      const pathParams: Record<string, string> = { ...step.request.pathParams };
      const query: Record<string, string | number | boolean | undefined> = { ...step.request.query };
      let bindingsResolved = true;
      for (const [param, binding] of Object.entries(step.paramBindings)) {
        const output = context.stepOutputs.get(binding.sourceStep);
        const value = output?.response ? extractByFields(output.response.body, binding.fields) : undefined;
        if (value === undefined) {
          bindingsResolved = false;
          stepResults.push({ step, blocked: true });
          break;
        }
        if (operation.parameters.some((p) => p.name === param && p.in === 'query')) {
          query[param] = value;
        } else {
          pathParams[param] = value;
        }
      }
      if (!bindingsResolved) {
        blocked = true;
        continue;
      }

      // Apply update mutations (only keys that conform to the request schema).
      let body: unknown = step.request.body;
      if (step.updateMutations !== undefined && body !== undefined && body !== null && typeof body === 'object' && !Array.isArray(body)) {
        const merged: Record<string, unknown> = { ...(body as Record<string, unknown>) };
        const jsonKey = Object.keys(operation.requestBody?.content ?? {}).find((mt) => /json/i.test(mt));
        const schema = jsonKey !== undefined ? operation.requestBody?.content[jsonKey]?.schema : undefined;
        for (const [key, value] of Object.entries(step.updateMutations)) {
          if (schema === undefined) {
            merged[key] = value;
            continue;
          }
          const candidate = { ...merged, [key]: value };
          if (validateJsonSchema(candidate, schema).valid) {
            merged[key] = value;
          }
        }
        body = merged;
      }

      const testCase: TestCase = {
        id: `${plan.id}#step${index}`,
        kind: 'workflow',
        name: step.name,
        operationId: step.operationId,
        seed: deriveSeed(baseSeed, plan.id, index),
        request: {
          method: operation.method,
          path: operation.path,
          pathParams,
          query,
          headers: { ...step.request.headers, ...step.headers },
          body,
          contentType: step.request.contentType
        },
        assertions: step.verifications.some(v => v.kind === 'delete-lifecycle' && v.readStep === index)
          ? positiveAssertions(operation).filter(a => a.type !== 'status-in') // resource-gone verifies 404/410 below
          : positiveAssertions(operation),
        workflow: { workflowId: plan.id, stepIndex: index, dependsOn: index > 0 ? [`${plan.id}#step${index - 1}`] : undefined },
        priority: 10
      };

      let result: TestCaseResult;
      try {
        result = await this.executeStep({ testCase, operation, step, stepIndex: index, workflowContext: context });
      } catch (err) {
        failed = true;
        stepResults.push({
          step,
          result: {
            testCaseId: testCase.id,
            operationId: testCase.operationId,
            status: 'errored',
            assertions: [],
            error: { code: 'WORKFLOW_STEP_ERROR', message: (err as Error).message, classification: 'agent-error' },
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            attempts: 1
          }
        });
        continue;
      }

      stepResults.push({ step, result });
      context.stepOutputs.set(index, { response: result.response, sentBody: testCase.request.body });

      if (result.status === 'failed' || result.status === 'errored') {
        failed = true;
      }

      // Track created resources for lifecycle + cleanup.
      if (step.role === 'create' && result.response !== undefined && result.response.status >= 200 && result.response.status < 300) {
        const id = extractByFields(result.response.body, idCandidates(step));
        if (id !== undefined) {
          const resource = this.resourceFor(operation);
          context.createdResources.push({
            resource: resource?.name ?? operation.path,
            pathTemplate: operation.path,
            id,
            deleteOperationId: resource?.operations.delete,
            deleted: false
          });
        }
      }
      if (step.role === 'delete' && result.response !== undefined && result.response.status >= 200 && result.response.status < 300) {
        const boundId = Object.values(step.paramBindings)[0];
        const value = boundId !== undefined ? extractByFields(context.stepOutputs.get(boundId.sourceStep)?.response?.body, boundId.fields) : undefined;
        if (value !== undefined) {
          const created = context.createdResources.find((r) => r.id === value);
          if (created !== undefined) created.deleted = true;
        }
      }
    }

    // Interpret semantic verifications once all referenced steps have run.
    this.evaluateVerifications(plan, stepResults, context);

    const anyFailed = stepResults.some((s) => s.result?.status === 'failed' || s.result?.status === 'errored') || failed;
    const anyBlocked = blocked || stepResults.some((s) => s.blocked === true);
    const status: WorkflowRunOutcome['status'] = anyFailed ? 'failed' : anyBlocked ? 'aborted' : 'completed';

    void rng;
    return { plan, status, stepResults, createdResources: context.createdResources };
  }

  private resourceFor(operation: ApiOperation) {
    return this.knowledge.resources.find((r) => operation.path === r.pathTemplate || operation.path === `${r.pathTemplate}/{${r.identifierParam}}`);
  }

  private evaluateVerifications(plan: WorkflowPlan, stepResults: WorkflowRunOutcome['stepResults'], context: WorkflowRunContext): void {
    const verifications: Array<{ stepIndex: number; verification: StepVerification }> = [];
    plan.steps.forEach((step, index) => {
      for (const verification of step.verifications) {
        verifications.push({ stepIndex: index, verification });
      }
    });
    void context;

    for (const { verification } of verifications) {
      switch (verification.kind) {
        case 'create-read-consistency': {
          const read = stepResults[verification.readStep]?.result;
          const create = stepResults[verification.createStep]?.result;
          if (read === undefined || create === undefined || read.response === undefined) continue;
          const sent = asRecord(context.stepOutputs.get(verification.createStep)?.sentBody);
          const readBody = asRecord(read.response.body);
          if (sent === undefined || readBody === undefined) continue;
          const fields: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(sent)) {
            if (key in readBody) fields[key] = value;
          }
          if (Object.keys(fields).length === 0) continue;
          const result = evaluateFieldsEqual(read.response.body, fields);
          attachAssertion(read, {
            type: 'persistence-equals',
            fields,
            description: `created values must persist (read after create: ${plan.id})`,
            severity: 'defect'
          }, result);
          break;
        }
        case 'update-persistence': {
          const read = stepResults[verification.readStep]?.result;
          if (read === undefined || read.response === undefined) continue;
          const sent = asRecord(context.stepOutputs.get(verification.updateStep)?.sentBody);
          const readBody = asRecord(read.response.body);
          if (sent === undefined || readBody === undefined) continue;
          const fields: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(sent)) {
            if (key in readBody && typeof value !== 'object') fields[key] = value;
          }
          if (Object.keys(fields).length === 0) continue;
          const result = evaluateFieldsEqual(read.response.body, fields);
          attachAssertion(read, {
            type: 'persistence-equals',
            fields,
            description: `updated values must persist (read after update: ${plan.id})`,
            severity: 'defect'
          }, result);
          break;
        }
        case 'create-in-list': {
          const list = stepResults[verification.listStep]?.result;
          if (list === undefined || list.response === undefined) continue;
          const create = stepResults[verification.createStep]?.result;
          const createdId = create?.response !== undefined ? extractByFields(create.response.body, idCandidates(plan.steps[verification.createStep] as WorkflowStepPlan)) : undefined;
          if (createdId === undefined) continue;
          const items = extractItems(list.response.body);
          const ids = items.map((item) => findIdInItem(item)).filter((id): id is string => id !== undefined);
          const present = ids.includes(createdId);
          attachAssertion(list, {
            type: 'pagination-completeness',
            fields: { expectedId: createdId },
            description: `created resource ${createdId} must appear in the collection listing`,
            severity: 'defect'
          }, {
            passed: present,
            message: present ? `created resource ${createdId} present in listing` : `created resource ${createdId} missing from listing (${ids.length} items)`,
            expected: `listing contains ${createdId}`,
            actual: present ? 'present' : 'absent'
          });
          break;
        }
        case 'delete-lifecycle': {
          const read = stepResults[verification.readStep]?.result;
          if (read === undefined || read.response === undefined) continue;
          const gone = read.response.status === 404 || read.response.status === 410;
          attachAssertion(read, {
            type: 'resource-gone',
            statuses: [404, 410],
            description: 'deleted resources must no longer be returned (RFC 9110 DELETE semantics)',
            severity: 'defect'
          }, {
            passed: gone,
            message: gone ? `deleted resource correctly returns ${read.response.status}` : `resource still accessible after delete (status ${read.response.status})`,
            expected: '404 or 410 after deletion',
            actual: String(read.response.status)
          });
          break;
        }
        case 'state-delta-invariant': {
          const after = stepResults[verification.afterStep]?.result;
          if (after === undefined || after.response === undefined) continue;
          const targetStepIndex = verification.afterStep - 1;
          const targetResult = stepResults[targetStepIndex]?.result;
          if (targetResult !== undefined && (targetResult.status !== 'passed' || targetResult.response === undefined || targetResult.response.status < 200 || targetResult.response.status >= 300)) {
            attachAssertion(after, {
              type: 'invariant',
              invariant: verification.invariant.expression,
              description: `state-delta invariant: ${verification.invariant.name ?? verification.invariant.expression}`,
              severity: 'info'
            }, {
              passed: true,
              message: `state-delta invariant not evaluated: the target operation did not succeed (${targetResult.response?.status ?? targetResult.status})`
            });
            continue;
          }
          const before = asRecord(stepResults[verification.beforeStep]?.result?.response?.body);
          const afterBody = asRecord(after.response.body);
          const request = asRecord(context.stepOutputs.get(targetStepIndex)?.sentBody);
          if (before === undefined || afterBody === undefined || request === undefined) continue;
          const evaluation = evaluateInvariant(verification.invariant.expression, {
            request,
            before,
            after: afterBody
          });
          attachAssertion(after, {
            type: 'invariant',
            invariant: verification.invariant.expression,
            description: `state-delta invariant: ${verification.invariant.name ?? verification.invariant.expression}`,
            severity: verification.invariant.severity === 'warning' ? 'warning' : 'defect'
          }, {
            passed: evaluation.satisfied,
            message: evaluation.satisfied
              ? 'state-delta invariant holds'
              : `state-delta invariant violated${evaluation.error !== undefined ? ` (${evaluation.error})` : ''}`,
            expected: verification.invariant.expression,
            actual: evaluation.error !== undefined ? `evaluation error: ${evaluation.error}` : 'violated'
          });
          break;
        }
        case 'idempotency-duplicate': {
          const second = stepResults[verification.secondStep]?.result;
          const first = stepResults[verification.firstStep]?.result;
          if (second === undefined || first === undefined || first.response === undefined || second.response === undefined) continue;
          const firstId = extractByFields(first.response.body, verification.idFields);
          const secondId = extractByFields(second.response.body, verification.idFields);
          const same = firstId !== undefined && secondId !== undefined && firstId === secondId;
          attachAssertion(second, {
            type: 'idempotent-same-id',
            jsonPath: verification.idFields.join('|'),
            description: 'duplicate submission with the same idempotency key must not create a second resource',
            severity: 'defect'
          }, {
            passed: same,
            message: same
              ? `idempotent resubmission returned the original resource (${firstId})`
              : `idempotent resubmission created a different resource (first: ${firstId ?? 'unknown'}, second: ${secondId ?? 'unknown'})`,
            expected: `same resource id (${firstId ?? '?'})`,
            actual: secondId ?? 'unknown'
          });
          break;
        }
      }
    }
  }
}

function idCandidates(step: WorkflowStepPlan): string[] {
  return ['id', `${step.operationId.replace(/^(create|get|update|delete|list)/i, '').toLowerCase()}Id`, 'userId', 'accountId', 'orderId', 'itemId', 'transactionId', 'resourceId'];
}

function attachAssertion(result: TestCaseResult, assertion: AssertionSpec, outcome: { passed: boolean; message: string; expected?: string; actual?: string }): void {
  const assertionResult: AssertionResult = {
    assertion,
    outcome: outcome.passed ? 'passed' : 'failed',
    message: outcome.message,
    expected: outcome.expected,
    actual: outcome.actual
  };
  result.assertions.push(assertionResult);
  if (!outcome.passed && result.status === 'passed') {
    result.status = 'failed';
  }
}

function evaluateFieldsEqual(body: unknown, fields: Record<string, unknown>): { passed: boolean; message: string; expected?: string; actual?: string } {
  const record = asRecord(body);
  if (record === undefined) {
    return { passed: false, message: 'response body is not an object', expected: 'object with persisted fields', actual: 'non-object' };
  }
  const mismatches: string[] = [];
  for (const [key, expected] of Object.entries(fields)) {
    const actual = record[key];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      mismatches.push(`${key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  if (mismatches.length === 0) {
    return { passed: true, message: 'values persisted correctly' };
  }
  return {
    passed: false,
    message: `persistence mismatch: ${mismatches.join('; ')}`,
    expected: JSON.stringify(fields),
    actual: JSON.stringify(record)
  };
}

export { generateValidRequest, uuidV4 };
