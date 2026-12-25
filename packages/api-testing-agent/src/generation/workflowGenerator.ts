/**
 * Stateful workflow generation.
 *
 * Produces WorkflowPlans: ordered step chains with runtime parameter bindings
 * (real identifiers from prior responses), update mutations, and semantic
 * verifications the workflow engine interprets (create-read consistency,
 * update persistence, delete lifecycle, state-delta invariants, idempotency).
 */

import type { ApiKnowledge, ApiOperation, InvariantSpec, JsonSchema, ResourceModel } from '../domain/models.js';
import { createRng, deriveSeed } from './rng.js';
import { generateValidRequest, schemaTypes, type GeneratedRequest } from './validData.js';

export type StepVerification =
  | { kind: 'create-read-consistency'; createStep: number; readStep: number }
  | { kind: 'update-persistence'; updateStep: number; readStep: number }
  | { kind: 'create-in-list'; createStep: number; listStep: number }
  | { kind: 'delete-lifecycle'; deleteStep: number; readStep: number }
  | { kind: 'state-delta-invariant'; invariant: InvariantSpec; beforeStep: number; afterStep: number }
  | { kind: 'idempotency-duplicate'; firstStep: number; secondStep: number; idFields: string[]; finalReadStep?: number };

export interface WorkflowStepPlan {
  name: string;
  operationId: string;
  role: 'create' | 'read' | 'update' | 'delete' | 'list' | 'action';
  request: GeneratedRequest;
  /** Runtime bindings: path/query param -> prior step response field. */
  paramBindings: Record<string, { sourceStep: number; fields: string[] }>;
  /** Field mutations applied to the body for update steps. */
  updateMutations?: Record<string, unknown>;
  /** Extra headers (e.g. Idempotency-Key). */
  headers?: Record<string, string>;
  verifications: StepVerification[];
}

export interface WorkflowPlan {
  id: string;
  name: string;
  subgoal?: string;
  steps: WorkflowStepPlan[];
  cleanup: boolean;
}

function opsById(knowledge: ApiKnowledge): Map<string, ApiOperation> {
  return new Map(knowledge.spec.operations.map((op) => [op.id, op]));
}

function pathParamNames(op: ApiOperation): string[] {
  return (op.path.match(/\{([^{}]+)\}/g) ?? []).map((m) => m.slice(1, -1));
}

function idFieldCandidates(resource: ResourceModel, operation: ApiOperation): string[] {
  const fromSchema: string[] = [];
  for (const media of Object.values(operation.responses['201' as string]?.content ?? operation.responses['200']?.content ?? {})) {
    if (media?.schema) {
      const props = (media.schema['properties'] as Record<string, unknown> | undefined) ?? {};
      fromSchema.push(...Object.keys(props));
    }
  }
  const names = [resource.identifierParam, `${resource.singular}Id`, `${resource.singular}_id`, 'id'];
  return [...new Set([...names, ...fromSchema.filter((p) => /(^|_)id$/i.test(p))])];
}

/** Deterministic mutation of a create body for update steps. */
export function mutateBodyForUpdate(body: unknown, rng: ReturnType<typeof createRng>): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (typeof value === 'string') {
      out[key] = `${value.slice(0, 24)}-upd-${rng.int(1, 99)}`;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = value + 1;
    } else if (typeof value === 'boolean') {
      out[key] = !value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function generateCrudWorkflow(
  resource: ResourceModel,
  knowledge: ApiKnowledge,
  baseSeed: number
): WorkflowPlan | undefined {
  const byId = opsById(knowledge);
  const create = resource.operations.create !== undefined ? byId.get(resource.operations.create) : undefined;
  const read = resource.operations.read !== undefined ? byId.get(resource.operations.read) : undefined;
  const update = resource.operations.update !== undefined ? byId.get(resource.operations.update) : undefined;
  const del = resource.operations.delete !== undefined ? byId.get(resource.operations.delete) : undefined;
  const list = resource.operations.list !== undefined ? byId.get(resource.operations.list) : undefined;

  if (create === undefined || (read === undefined && del === undefined)) return undefined;

  const steps: WorkflowStepPlan[] = [];
  const rng = createRng(deriveSeed(baseSeed, 'crud', resource.name));
  let createIndex = -1;
  let lastRead = -1;

  // 1. Create
  const createRequest = generateValidRequest(create, rng);
  createIndex = steps.length;
  steps.push({
    name: `create ${resource.singular}`,
    operationId: create.id,
    role: 'create',
    request: createRequest,
    paramBindings: {},
    verifications: []
  });

  const idFields = idFieldCandidates(resource, create);

  const addReadAfter = (name: string, role: WorkflowStepPlan['role']): number => {
    if (read === undefined) return -1;
    const index = steps.length;
    const request = generateValidRequest(read, rng);
    const bindings: WorkflowStepPlan['paramBindings'] = {};
    for (const param of pathParamNames(read)) {
      bindings[param] = { sourceStep: createIndex, fields: idFields };
    }
    steps.push({ name, operationId: read.id, role, request, paramBindings: bindings, verifications: [] });
    return index;
  };

  // 2. Read created resource; verify create-read consistency.
  const readIndex = addReadAfter(`read created ${resource.singular}`, 'read');
  if (readIndex >= 0) {
    lastRead = readIndex;
    steps[createIndex]?.verifications.push({ kind: 'create-read-consistency', createStep: createIndex, readStep: readIndex });
  }

  // 3. Update + read again; verify persistence.
  if (update !== undefined && read !== undefined) {
    const updateIndex = steps.length;
    const updateRequest = generateValidRequest(update, rng);
    const bindings: WorkflowStepPlan['paramBindings'] = {};
    for (const param of pathParamNames(update)) {
      bindings[param] = { sourceStep: createIndex, fields: idFields };
    }
    steps.push({
      name: `update ${resource.singular}`,
      operationId: update.id,
      role: 'update',
      request: updateRequest,
      paramBindings: bindings,
      updateMutations: mutateBodyForUpdate(createRequest.body, rng),
      verifications: []
    });
    const readAfterIndex = addReadAfter(`read updated ${resource.singular}`, 'read');
    if (readAfterIndex >= 0) {
      lastRead = readAfterIndex;
      steps[updateIndex]?.verifications.push({ kind: 'update-persistence', updateStep: updateIndex, readStep: readAfterIndex });
    }
  }

  // 4. List; verify created id is present (only for non-paginated lists;
  //    paginated lists are covered by the dedicated pagination walker).
  if (list !== undefined && list.pagination === undefined) {
    const listIndex = steps.length;
    const request = generateValidRequest(list, rng);
    steps.push({ name: `list ${resource.name}`, operationId: list.id, role: 'list', request, paramBindings: {}, verifications: [] });
    steps[createIndex]?.verifications.push({ kind: 'create-in-list', createStep: createIndex, listStep: listIndex });
  }

  // 5. Delete + read deleted; verify lifecycle.
  if (del !== undefined) {
    const deleteIndex = steps.length;
    const request = generateValidRequest(del, rng);
    const bindings: WorkflowStepPlan['paramBindings'] = {};
    for (const param of pathParamNames(del)) {
      bindings[param] = { sourceStep: createIndex, fields: idFields };
    }
    steps.push({ name: `delete ${resource.singular}`, operationId: del.id, role: 'delete', request, paramBindings: bindings, verifications: [] });
    if (read !== undefined) {
      const readDeletedIndex = addReadAfter(`read deleted ${resource.singular}`, 'read');
      if (readDeletedIndex >= 0) {
        steps[readDeletedIndex]?.verifications.push({ kind: 'delete-lifecycle', deleteStep: deleteIndex, readStep: readDeletedIndex });
      }
    }
  }

  void lastRead;
  return {
    id: `crud-${resource.name}`,
    name: `${resource.name} CRUD lifecycle`,
    steps,
    cleanup: true
  };
}

/** Build the provider chain for an operation's path parameters (bounded, acyclic). */
function buildProviderChain(operation: ApiOperation, knowledge: ApiKnowledge): Array<{ op: ApiOperation; fields: string[]; param: string }> {
  const byId = opsById(knowledge);
  const chain: Array<{ op: ApiOperation; fields: string[]; param: string }> = [];
  const visited = new Set<string>([operation.id]);

  const resolve = (op: ApiOperation, depth: number): void => {
    if (depth > 6) return;
    for (const param of pathParamNames(op)) {
      const dep = knowledge.dependencies.find((d) => d.toOperationId === op.id && d.param === param);
      if (dep === undefined) continue;
      const provider = byId.get(dep.fromOperationId);
      if (provider === undefined || visited.has(provider.id)) continue;
      visited.add(provider.id);
      resolve(provider, depth + 1);
      chain.push({ op: provider, fields: dep.extractFrom, param });
    }
  };
  resolve(operation, 0);
  return chain;
}

function providerSteps(
  operation: ApiOperation,
  knowledge: ApiKnowledge,
  rng: ReturnType<typeof createRng>,
  stepIndexOffset: number
): { steps: WorkflowStepPlan[]; bindings: Record<string, { sourceStep: number; fields: string[] }> } {
  const chain = buildProviderChain(operation, knowledge);
  const steps: WorkflowStepPlan[] = [];
  const bindings: Record<string, { sourceStep: number; fields: string[] }> = {};
  for (const provider of chain) {
    const request = generateValidRequest(provider.op, rng);
    const providerIndex = stepIndexOffset + steps.length;
    const providerBindings: WorkflowStepPlan['paramBindings'] = {};
    for (const param of pathParamNames(provider.op)) {
      // Nested providers were already resolved earlier in the chain.
      const earlier = steps.findIndex((s) => s.operationId === provider.op.id);
      void earlier;
    }
    steps.push({
      name: `create ${provider.op.id}`,
      operationId: provider.op.id,
      role: provider.op.method === 'POST' || provider.op.method === 'PUT' ? 'create' : 'action',
      request,
      paramBindings: providerBindings,
      verifications: []
    });
    bindings[provider.param] = { sourceStep: providerIndex, fields: provider.fields };
  }
  // Re-bind nested params between provider steps themselves.
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] as WorkflowStepPlan;
    const op = knowledge.spec.operations.find((o) => o.id === step.operationId);
    if (!op) continue;
    for (const param of pathParamNames(op)) {
      const dep = knowledge.dependencies.find((d) => d.toOperationId === op.id && d.param === param);
      if (dep === undefined) continue;
      const sourceIndex = steps.findIndex((s) => s.operationId === dep.fromOperationId);
      if (sourceIndex >= 0 && sourceIndex < i) {
        step.paramBindings[param] = { sourceStep: stepIndexOffset + sourceIndex, fields: dep.extractFrom };
      }
    }
  }
  return { steps, bindings };
}

/**
 * Business workflows: one per state-delta invariant operation and one per
 * idempotent operation, with provider chains and verification steps.
 */
export function generateBusinessWorkflows(
  knowledge: ApiKnowledge,
  baseSeed: number,
  opts?: { filterOperationIds?: Set<string> }
): WorkflowPlan[] {
  const byId = opsById(knowledge);
  const plans: WorkflowPlan[] = [];

  const invariantOps = knowledge.spec.operations.filter(
    (op) =>
      op.invariants.some((inv) => inv.scope === 'state-delta') &&
      (opts?.filterOperationIds === undefined || opts.filterOperationIds.has(op.id))
  );
  const idempotentOps = knowledge.spec.operations.filter(
    (op) =>
      op.idempotency !== undefined &&
      (opts?.filterOperationIds === undefined || opts.filterOperationIds.has(op.id))
  );

  for (const op of invariantOps) {
    const invariant = op.invariants.find((inv) => inv.scope === 'state-delta');
    if (invariant === undefined) continue;
    const readOp = invariant.readOperationId !== undefined ? byId.get(invariant.readOperationId) : undefined;
    if (readOp === undefined) continue;

    const rng = createRng(deriveSeed(baseSeed, 'invariant', op.id));
    const steps: WorkflowStepPlan[] = [];
    const providerInfo = providerSteps(op, knowledge, rng, 0);
    steps.push(...providerInfo.steps);
    const bindings = { ...providerInfo.bindings };

    // Read before.
    const beforeIndex = steps.length;
    const beforeRequest = generateValidRequest(readOp, rng);
    const beforeBindings: WorkflowStepPlan['paramBindings'] = {};
    for (const param of pathParamNames(readOp)) {
      const source = bindings[param];
      if (source !== undefined) beforeBindings[param] = source;
      else if (readOp.path === op.path) beforeBindings[param] = { sourceStep: steps.length - 1, fields: ['id', `${op.path.split('/')[1] ?? 'x'}Id`] };
    }
    steps.push({
      name: `read state before ${op.id}`,
      operationId: readOp.id,
      role: 'read',
      request: beforeRequest,
      paramBindings: beforeBindings,
      verifications: []
    });

    // Target operation. State transitions prefer the first documented enum
    // value to maximize the chance of a successful, invariant-relevant call.
    const targetIndex = steps.length;
    const targetRequest = generateValidRequest(op, rng);
    preferFirstEnumValues(targetRequest.body, requestBodySchema(op));
    steps.push({
      name: `execute ${op.id}`,
      operationId: op.id,
      role: 'action',
      request: targetRequest,
      paramBindings: { ...bindings },
      verifications: []
    });

    // Read after.
    const afterIndex = steps.length;
    const afterRequest = generateValidRequest(readOp, rng);
    steps.push({
      name: `read state after ${op.id}`,
      operationId: readOp.id,
      role: 'read',
      request: afterRequest,
      paramBindings: { ...beforeBindings },
      verifications: [
        { kind: 'state-delta-invariant', invariant, beforeStep: beforeIndex, afterStep: afterIndex }
      ]
    });
    void targetIndex;

    plans.push({
      id: `invariant-${op.id}`,
      name: `state invariant: ${invariant.name ?? invariant.expression.slice(0, 40)}`,
      steps,
      cleanup: true
    });
  }

  for (const op of idempotentOps) {
    if (op.idempotency === undefined) continue;
    const rng = createRng(deriveSeed(baseSeed, 'idempotency', op.id));
    const steps: WorkflowStepPlan[] = [];
    const providerInfo = providerSteps(op, knowledge, rng, 0);
    steps.push(...providerInfo.steps);
    const bindings = { ...providerInfo.bindings };

    const idempotencyKey = `idem-${deriveSeed(baseSeed, 'key', op.id).toString(16)}`;
    const firstRequest = generateValidRequest(op, rng);
    const firstIndex = steps.length;
    steps.push({
      name: `submit ${op.id} (idempotency key)`,
      operationId: op.id,
      role: 'action',
      request: firstRequest,
      paramBindings: { ...bindings },
      headers: { [op.idempotency.header]: idempotencyKey },
      verifications: []
    });

    // Determine the id field to compare from the response schema.
    const idFields = responseIdFields(op);
    // The resubmission replays the SAME request (that is what idempotency means).
    const secondRequest = {
      ...firstRequest,
      query: { ...firstRequest.query },
      pathParams: { ...firstRequest.pathParams }
    };
    const secondIndex = steps.length;
    steps.push({
      name: `resubmit ${op.id} (same idempotency key)`,
      operationId: op.id,
      role: 'action',
      request: secondRequest,
      paramBindings: { ...bindings },
      headers: { [op.idempotency.header]: idempotencyKey },
      verifications: []
    });
    steps[secondIndex]?.verifications.push({
      kind: 'idempotency-duplicate',
      firstStep: firstIndex,
      secondStep: secondIndex,
      idFields
    });

    plans.push({
      id: `idempotency-${op.id}`,
      name: `idempotency: ${op.id}`,
      steps,
      cleanup: true
    });
  }

  return plans;
}

function requestBodySchema(op: ApiOperation): JsonSchema | undefined {
  const jsonKey = Object.keys(op.requestBody?.content ?? {}).find((mt) => /json/i.test(mt));
  return jsonKey !== undefined ? op.requestBody?.content[jsonKey]?.schema : undefined;
}

function preferFirstEnumValues(body: unknown, schema: JsonSchema | undefined): void {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return;
  if (schema === undefined) return;
  const properties = (schema['properties'] as Record<string, JsonSchema> | undefined) ?? {};
  const required = new Set((schema['required'] as string[] | undefined) ?? []);
  for (const [key, propertySchema] of Object.entries(properties)) {
    const enumValues = propertySchema['enum'] as Array<string | number> | undefined;
    if (enumValues === undefined || enumValues.length === 0) continue;
    if (key in (body as Record<string, unknown>) || required.has(key)) {
      (body as Record<string, unknown>)[key] = enumValues[0];
    }
  }
}

function responseIdFields(op: ApiOperation): string[] {
  const fields: string[] = [];
  for (const response of Object.values(op.responses)) {
    for (const media of Object.values(response.content ?? {})) {
      if (media?.schema && schemaTypes(media.schema).includes('object')) {
        const props = (media.schema['properties'] as Record<string, unknown> | undefined) ?? {};
        for (const key of Object.keys(props)) {
          if (/(^|_)id$/i.test(key)) fields.push(key);
        }
      }
    }
  }
  return [...new Set([...fields, 'id', 'transactionId'])];
}
