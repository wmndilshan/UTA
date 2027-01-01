/**
 * Test planner: turns an objective and the API knowledge model into an
 * ordered, prioritized plan of workflows, per-operation test categories,
 * auth contract checks and consistency checks.
 */

import type { ApiKnowledge, RunMode, TestCaseKind } from '../domain/models.js';
import type { Subgoal } from './objectiveParser.js';
import { parseObjective } from './objectiveParser.js';
import { generateBusinessWorkflows, generateCrudWorkflow, type WorkflowPlan } from '../generation/workflowGenerator.js';

export type PlanItemKind =
  | 'workflow'
  | 'operation-tests'
  | 'auth-check'
  | 'consistency-pagination'
  | 'consistency-sort'
  | 'probe-unknown-id'
  | 'observed-detail';

export interface PlanItem {
  kind: PlanItemKind;
  /** operationId or workflow id. */
  ref: string;
  priority: number;
  reason: string;
  categories?: TestCaseKind[];
}

export interface TestPlan {
  objective: string;
  subgoals: Subgoal[];
  items: PlanItem[];
  workflows: WorkflowPlan[];
  seed: number;
  warnings: string[];
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function buildTestPlan(args: {
  knowledge: ApiKnowledge;
  objective: string;
  subgoals?: Subgoal[];
  mode: RunMode;
  seed: number;
}): TestPlan {
  const { knowledge, objective, mode, seed } = args;
  const parsed = args.subgoals !== undefined
    ? { objective, subgoals: args.subgoals }
    : parseObjective(objective);
  const warnings: string[] = [];
  const items: PlanItem[] = [];
  const workflows: WorkflowPlan[] = [];

  const objectiveText = objective.toLowerCase();
  const focusedResources = new Set(
    knowledge.resources.filter(
      (r) => objectiveText.includes(r.name.toLowerCase()) || objectiveText.includes(r.singular.toLowerCase())
    ).map((r) => r.name)
  );
  const focusBoost = (operationId: string): number => {
    for (const resource of focusedResources) {
      const model = knowledge.resources.find((r) => r.name === resource);
      if (model === undefined) continue;
      const roleIds = Object.values(model.operations).filter((v): v is string => typeof v === 'string');
      if (roleIds.includes(operationId)) return -5;
    }
    return 0;
  };

  // --- Workflows (mutation mode only: they create state) -------------------
  if (mode === 'read-only') {
    warnings.push('read-only mode: stateful CRUD and business workflows are skipped (mutations are not authorized).');
  } else {
    for (const resource of knowledge.resources) {
      const plan = generateCrudWorkflow(resource, knowledge, seed);
      if (plan !== undefined) {
        workflows.push(plan);
        items.push({ kind: 'workflow', ref: plan.id, priority: 10 + focusBoost(plan.steps[0]?.operationId ?? ''), reason: `${resource.name} CRUD lifecycle` });
      }
    }
    const business = generateBusinessWorkflows(knowledge, seed);
    for (const plan of business) {
      workflows.push(plan);
      items.push({ kind: 'workflow', ref: plan.id, priority: 10 + focusBoost(plan.steps[0]?.operationId ?? ''), reason: plan.name });
    }
  }

  // --- Per-operation test categories ---------------------------------------
  for (const operation of knowledge.spec.operations) {
    if (mode === 'read-only' && MUTATION_METHODS.has(operation.method)) {
      continue;
    }
    const categories: TestCaseKind[] = ['positive'];
    const hasMutableSurface =
      operation.requestBody !== undefined ||
      operation.parameters.some((p) => (p.in === 'query' || p.in === 'header') && p.schema !== undefined);
    if (hasMutableSurface) {
      categories.push('negative', 'boundary');
    }
    if (operation.requestBody !== undefined) {
      categories.push('property');
    }
    const isSmokeOnly = operation.provenance === 'USER_CONFIRMED';
    const smokeCategories = isSmokeOnly ? (['positive'] as TestCaseKind[]) : categories;
    items.push({
      kind: 'operation-tests',
      ref: operation.id,
      priority: 20 + focusBoost(operation.id) + (isSmokeOnly ? 5 : 0),
      reason: `operation coverage: ${operation.method} ${operation.path}`,
      categories: smokeCategories
    });
  }

  // --- Auth contract checks -------------------------------------------------
  for (const operation of knowledge.spec.operations) {
    if (operation.security.length === 0) continue;
    const documents401 = Object.keys(operation.responses).some((key) => key === '401' || key === '4XX' || key === 'default');
    if (!documents401) continue;
    if (mode === 'read-only' && MUTATION_METHODS.has(operation.method)) continue;
    items.push({
      kind: 'auth-check',
      ref: operation.id,
      priority: 25,
      reason: `authorization contract: ${operation.method} ${operation.path} requires authentication`
    });
  }

  // --- Consistency: pagination ----------------------------------------------
  for (const paginationOp of knowledge.paginationOps) {
    const operation = knowledge.spec.operations.find((op) => op.id === paginationOp.operationId);
    if (operation === undefined || operation.method !== 'GET') continue;
    items.push({
      kind: 'consistency-pagination',
      ref: operation.id,
      priority: 30,
      reason: `pagination consistency: ${operation.method} ${operation.path} (${paginationOp.spec.style})`
    });
  }

  // --- Consistency: sorting ---------------------------------------------------
  for (const operation of knowledge.spec.operations) {
    if (operation.method !== 'GET') continue;
    const sortParam = operation.parameters.find(
      (p) => p.in === 'query' && (p.name === 'sort' || p.name === 'orderBy' || p.name === 'order') && p.schema?.['enum'] !== undefined
    );
    if (sortParam === undefined) continue;
    items.push({
      kind: 'consistency-sort',
      ref: operation.id,
      priority: 30,
      reason: `sorting consistency: ${operation.method} ${operation.path} (${sortParam.name})`
    });
  }

  // --- Unknown-id probes ------------------------------------------------------
  for (const operation of knowledge.spec.operations) {
    if (operation.method !== 'GET') continue;
    if (!/\{[^{}]+\}/.test(operation.path)) continue;
    // Last, so that every listing has already been read: no mutation is needed to know a real id.
    items.push({
      kind: 'observed-detail',
      ref: operation.id,
      priority: 45,
      reason: `listed records must open: ${operation.method} ${operation.path}`
    });
    const documents404 = Object.keys(operation.responses).some((key) => key === '404' || key === '410' || key === '4XX');
    if (!documents404) continue;
    items.push({
      kind: 'probe-unknown-id',
      ref: operation.id,
      priority: 35,
      reason: `resource-not-found semantics: ${operation.method} ${operation.path}`
    });
  }

  items.sort((a, b) => a.priority - b.priority || a.ref.localeCompare(b.ref));

  if (knowledge.invariants.length > 0 && mode === 'read-only') {
    warnings.push('read-only mode: state-delta invariants require mutations and are skipped.');
  }

  return {
    objective: parsed.objective,
    subgoals: parsed.subgoals,
    items,
    workflows,
    seed,
    warnings
  };
}
