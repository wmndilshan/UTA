/**
 * The API Testing Agent: public SDK surface and run orchestrator.
 *
 * Phases: discovery -> planning -> stateful workflows -> per-operation
 * tests (positive/negative/boundary/property) -> auth contract checks ->
 * consistency checks (pagination, sorting, unknown-id probes) -> defect
 * investigation (classification, dedup, reproduction, minimization,
 * regression generation) -> cleanup of run-created resources -> reporting.
 */

import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ApiKnowledge,
  ApiOperation,
  AssertionResult,
  BudgetConfig,
  CapturedResponse,
  OperationCoverage,
  PaginationSpec,
  RunCounters,
  RunMode,
  RunResult,
  TestCase,
  TestCaseResult
} from '../domain/models.js';
import type { AgentConfig } from '../domain/config.js';
import { ApiAgentError, ConfigError, toStructuredError } from '../domain/errors.js';
import { createEventEmitter, type AgentEvent, type AgentEventName, type EventListener } from '../domain/events.js';
import { createRedactor, type Redactor } from '../domain/redaction.js';
import { runDiscovery, type DiscoveryInput } from '../discovery/index.js';
import { buildApiKnowledge } from '../understanding/apiKnowledge.js';
import { parseObjective, mergeLlmSubgoals, type ObjectiveLlmProvider, type Subgoal } from '../planning/objectiveParser.js';
import { buildTestPlan, type TestPlan } from '../planning/testPlanner.js';
import { createRng, deriveSeed, hashString } from '../generation/rng.js';
import { generateValidRequest, uuidV4, type GeneratedRequest } from '../generation/validData.js';
import { generatePropertyVariations } from '../generation/propertyGenerator.js';
import { generateNegativeCases } from '../generation/invalidData.js';
import { generateBoundaryCases, type BoundaryCase } from '../generation/boundaryData.js';
import { WorkflowEngine, type WorkflowRunOutcome } from '../workflows/stateMachine.js';
import { ResourceLifecycle } from '../workflows/resourceLifecycle.js';
import { extractItems, walkPagination } from '../workflows/pagination.js';
import { collectionPathOf } from '../understanding/resourceGraph.js';
import { negativeAssertions, positiveAssertions } from '../oracles/evaluate.js';
import { executeTestCase, type ExecutorContext } from './executor.js';
import { BudgetManager } from './budgetManager.js';
import { validateAgentConfig, validateBudgetConfig } from './configValidator.js';
import { investigate, type HistoryEntry } from './investigator.js';
import { buildNetworkGuard } from '../execution/networkGuard.js';
import { HttpClient, type HttpExecOptions } from '../execution/httpClient.js';
import { RateLimiter } from '../execution/rateLimiter.js';
import { DEFAULT_RETRY_POLICY } from '../execution/retryPolicy.js';
import { buildRequest } from '../execution/requestBuilder.js';
import { AuthManager, buildProfileMap } from '../authentication/tokenLifecycle.js';
import { createCredentialProvider } from '../authentication/credentialProvider.js';
import {
  AGENT_VERSION,
  buildRunReport,
  writeArtifacts
} from '../reporting/reportBuilder.js';
import type { RunReport } from '../domain/models.js';
import type { RegressionCase } from '../investigation/regressionGenerator.js';
import type { RegressionExecutor as RegressionExecutorLike } from './regressionExecutor.js';

export interface AgentRunInput {
  discovery?: DiscoveryInput;
  objective?: string;
  plan?: TestPlan;
}

export interface AgentRunOptions {
  budgets?: BudgetConfig;
  seed?: number;
  signal?: AbortSignal;
  persist?: boolean;
  outputDir?: string;
}

export interface DiscoveryOutcome {
  knowledge: ApiKnowledge;
  warnings: string[];
}

export interface ReplayOutcome {
  runId: string;
  skipped: number;
  cases: Array<{ name: string; passed: boolean; skipped?: boolean; failure?: string }>;
  passed: number;
  failed: number;
}

export interface ApiTestingAgent {
  readonly version: string;
  discover(input: DiscoveryInput, opts?: { signal?: AbortSignal }): Promise<DiscoveryOutcome>;
  plan(input: { discovery: DiscoveryOutcome; objective?: string; mode?: RunMode; seed?: number; llm?: ObjectiveLlmProvider }): Promise<TestPlan>;
  run(input: AgentRunInput, opts?: AgentRunOptions): Promise<RunResult>;
  getReport(runId: string): Promise<RunReport>;
  replay(runId: string, opts?: { baseUrl?: string; signal?: AbortSignal }): Promise<ReplayOutcome>;
  on(event: AgentEventName, listener: EventListener): () => void;
}

let runCounter = 0;

class ApiTestingAgentImpl implements ApiTestingAgent {
  readonly version = AGENT_VERSION;
  private readonly config: AgentConfig;
  private readonly redactor: Redactor;
  private readonly emitter = createEventEmitter();
  private readonly reports = new Map<string, RunReport>();
  private readonly runDirs = new Map<string, string>();

  constructor(config: unknown, private readonly llmProvider?: ObjectiveLlmProvider) {
    this.config = validateAgentConfig(config);
    this.redactor = createRedactor();
  }

  on(event: AgentEventName, listener: EventListener): () => void {
    return this.emitter.on(event, listener);
  }

  private emit(event: AgentEvent): void {
    this.emitter.emit(event);
  }

  async discover(input: DiscoveryInput): Promise<DiscoveryOutcome> {
    const result = await runDiscovery(input);
    return { knowledge: buildApiKnowledge(result.spec), warnings: result.spec.warnings.map((w) => w.message) };
  }

  async plan(input: { discovery: DiscoveryOutcome; objective?: string; mode?: RunMode; seed?: number; llm?: ObjectiveLlmProvider }): Promise<TestPlan> {
    const objective = input.objective ?? 'Comprehensive API validation: exercise every discovered operation';
    const mode = input.mode ?? this.config.target.mode;
    const seed = input.seed ?? 42;
    let subgoals: Subgoal[] | undefined;
    const llm = input.llm ?? this.llmProvider;
    if (llm !== undefined) {
      const parsed = parseObjective(objective);
      const suggestions = await llm.suggestSubgoals({
        objective,
        operations: input.discovery.knowledge.spec.operations.map((op) => `${op.method} ${op.path}`)
      });
      subgoals = mergeLlmSubgoals(parsed, suggestions).subgoals;
    }
    return buildTestPlan({
      knowledge: input.discovery.knowledge,
      objective,
      subgoals,
      mode,
      seed
    });
  }

  async run(input: AgentRunInput, opts: AgentRunOptions = {}): Promise<RunResult> {
    runCounter += 1;
    const seed = opts.seed ?? 42;
    const runId = `run-${new Date().toISOString().replace(/[:.]/g, '')}-${String(runCounter).padStart(3, '0')}`;
    const mode = this.config.target.mode;
    const startedAt = new Date().toISOString();

    validateBudgetConfig(opts.budgets);
    const budgets: BudgetConfig = { ...this.config.defaults, ...opts.budgets };
    const budget = new BudgetManager(runId, budgets, (event) => this.emit(event));
    const rateLimiter = new RateLimiter(this.config.network?.requestsPerSecond ?? 0);
    const guard = buildNetworkGuard(this.config.network, this.config.target.baseUrl);
    const http = new HttpClient(guard);
    const authManager = new AuthManager(
      buildProfileMap({ auth: this.config.auth, authProfiles: this.config.authProfiles }),
      createCredentialProvider(),
      this.redactor,
      http,
      this.config.target.baseUrl,
      () => execOptions()
    );

    const execOptions = (): HttpExecOptions => ({
      timeoutMs: this.config.network?.requestTimeoutMs ?? 10_000,
      maxResponseBytes: 5 * 1024 * 1024,
      redirectPolicy: this.config.network?.redirectPolicy ?? 'manual-same-origin',
      maxRedirectHops: this.config.network?.maxRedirectHops ?? 3,
      signal: opts.signal,
      admitRequest: () => {
        if (!budget.canMakeRequest()) return false;
        budget.recordRequest();
        return true;
      }
    });

    const ctx: ExecutorContext = {
      runId,
      baseUrl: this.config.target.baseUrl,
      http,
      rateLimiter,
      authManager,
      redactor: this.redactor,
      budget,
      emit: (event) => this.emit(event),
      execOptions,
      retryConfig: { ...DEFAULT_RETRY_POLICY, maxRetries: budgets.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries },
      signal: opts.signal
    };

    const warnings: string[] = [];
    let objective = input.objective ?? 'Comprehensive API validation: exercise every discovered operation';
    let plan: TestPlan | undefined = input.plan;

    this.emit({ type: 'run.started', at: startedAt, runId, data: { objective, mode, target: this.config.target.baseUrl, seed, budgets } });

    try {
      // --- Discovery -------------------------------------------------------
      let knowledge: ApiKnowledge;
      if (input.discovery !== undefined) {
        const outcome = await runDiscovery(input.discovery);
        knowledge = buildApiKnowledge(outcome.spec);
        warnings.push(...outcome.spec.warnings.map((w) => `${w.code}: ${w.message}`));
      } else if (plan !== undefined) {
        throw new ConfigError('When a pre-built plan is supplied, discovery must be provided too');
      } else {
        throw new ConfigError('run() requires a discovery input (specification or route catalog)');
      }
      if (guard.loopbackAutoAllowed && (this.config.network?.allowLoopback ?? undefined) === undefined) {
        warnings.push('network policy: loopback access auto-allowed because the target baseUrl is a loopback address.');
      }
      this.emit({
        type: 'discovery.completed',
        at: new Date().toISOString(),
        runId,
        data: { operations: knowledge.spec.operations.length, warnings: warnings.length }
      });

      // --- Planning --------------------------------------------------------
      if (plan === undefined) {
        let subgoals: Subgoal[] | undefined;
        if (this.llmProvider !== undefined && budget.canCallLlm()) {
          const parsed = parseObjective(objective);
          const suggestions = await this.llmProvider.suggestSubgoals({
            objective,
            operations: knowledge.spec.operations.map((op) => `${op.method} ${op.path}`)
          });
          budget.recordLlmCall(0);
          const merged = mergeLlmSubgoals(parsed, suggestions);
          subgoals = merged.subgoals;
          if (merged.rejected.length > 0) {
            warnings.push(`LLM subgoal suggestions rejected as unvalidatable: ${merged.rejected.join('; ')}`);
          }
        }
        plan = buildTestPlan({ knowledge, objective, subgoals, mode, seed });
        objective = plan.objective;
      }
      warnings.push(...plan.warnings);
      this.emit({
        type: 'plan.created',
        at: new Date().toISOString(),
        runId,
        data: { items: plan.items.length, workflows: plan.workflows.length, subgoals: plan.subgoals.map((s) => s.text) }
      });

      // --- Execution -------------------------------------------------------
      const history: HistoryEntry[] = [];
      const lifecycle = new ResourceLifecycle();
      const workflowOutcomes: WorkflowRunOutcome[] = [];
      const operationsById = new Map(knowledge.spec.operations.map((op) => [op.id, op]));
      const rng = createRng(seed);
      const listedRecords = new Map<string, Array<Record<string, unknown>>>();
      let targetAnswered = false;
      let unansweredCases = 0;
      let lastTransportError = '';
      let runStatus: RunResult['status'] = 'completed';
      let reason: string | undefined;

      const executeAndRecord = async (testCase: TestCase, operation: ApiOperation): Promise<TestCaseResult> => {
        const result = await executeTestCase(ctx, testCase, operation, {
          authProfile: (testCase.meta?.['authProfile'] as string | undefined) ?? undefined
        });
        history.push({ testCase, result });
        if (result.response !== undefined) {
          targetAnswered = true;
          const status = result.response.status;
          if (operation.method === 'GET' && status >= 200 && status < 300 && !operation.path.includes('{')) {
            const items = (extractItems(result.response.body) ?? []).filter(isRecord).slice(0, 2);
            if (items.length > 0) listedRecords.set(collectionPathOf(operation.path), items);
          }
        } else if (result.status === 'errored') {
          unansweredCases += 1;
          lastTransportError = result.error?.message ?? 'no response';
        }
        return result;
      };
      /** Nothing ever answered: more requests would only burn the budget on the same failure. */
      const unreachable = (): boolean => !targetAnswered && unansweredCases >= 3;

      const aborted = (): boolean => opts.signal?.aborted === true;

      // Step 1: stateful workflows.
      for (const workflow of plan.workflows) {
        if (aborted()) {
          runStatus = 'cancelled';
          reason = 'aborted by caller signal';
          break;
        }
        if (unreachable()) break;
        if (!budget.canRunTestCase()) {
          runStatus = 'incomplete';
          reason = `budget ${budget.isExhausted() ?? 'unknown'} exhausted before workflow ${workflow.id}`;
          break;
        }
        const engine = new WorkflowEngine(knowledge, async (args) => {
          return executeAndRecord(args.testCase, args.operation);
        });
        const outcome = await engine.run(workflow, seed, rng);
        workflowOutcomes.push(outcome);
        for (const resource of outcome.createdResources) {
          lifecycle.register(resource);
        }
      }

      // Step 2: plan items (operation tests, auth checks, consistency).
      if (runStatus === 'completed') {
        for (const item of plan.items) {
          if (aborted()) {
            runStatus = 'cancelled';
            reason = 'aborted by caller signal';
            break;
          }
          if (unreachable()) break;
          if (budget.isExhausted() !== null) {
            runStatus = 'incomplete';
            reason = `budget ${budget.isExhausted()} exhausted`;
            break;
          }
          if (item.kind === 'workflow') continue; // handled in step 1

          const operation = operationsById.get(item.ref);
          if (operation === undefined) {
            warnings.push(`plan item references unknown operation ${item.ref}`);
            continue;
          }
          if (!budget.canStartOperation()) {
            runStatus = 'incomplete';
            reason = 'budget maxOperations exhausted';
            break;
          }
          budget.recordOperation();

          switch (item.kind) {
            case 'operation-tests': {
              const cases = this.buildOperationCases(operation, item.categories ?? ['positive'], seed, budget, knowledge);
              for (const testCase of cases) {
                if (aborted() || unreachable() || budget.isExhausted() !== null) break;
                await executeAndRecord(testCase, operation);
              }
              break;
            }
            case 'auth-check': {
              const cases = this.buildAuthCases(operation, seed, budget);
              for (const testCase of cases) {
                if (aborted() || budget.isExhausted() !== null) break;
                await executeAndRecord(testCase, operation);
              }
              break;
            }
            case 'probe-unknown-id': {
              const testCase = this.buildUnknownIdProbe(operation, seed, lifecycle);
              if (testCase !== undefined) {
                await executeAndRecord(testCase, operation);
              }
              break;
            }
            case 'observed-detail': {
              // Earlier listings carried generated filters and may have matched nothing: ask once without any.
              const collection = collectionPathOf(operation.path);
              const listing = knowledge.spec.operations.find((op) => op.method === 'GET' && op.path === collection);
              if (listing !== undefined && !listedRecords.has(collection) && !aborted() && budget.isExhausted() === null) {
                await executeAndRecord(this.buildPlainListing(listing, seed), listing);
              }
              for (const testCase of this.buildObservedDetailCases(operation, seed, listedRecords)) {
                if (aborted() || budget.isExhausted() !== null) break;
                await executeAndRecord(testCase, operation);
              }
              break;
            }
            case 'consistency-pagination': {
              await this.runPaginationWalk(ctx, operation, knowledge, lifecycle, history, seed, executeAndRecord);
              break;
            }
            case 'consistency-sort': {
              const cases = this.buildSortCases(operation, seed, budget);
              for (const testCase of cases) {
                if (aborted() || budget.isExhausted() !== null) break;
                await executeAndRecord(testCase, operation);
              }
              break;
            }
          }
        }
      }

      if (runStatus === 'completed' && unreachable()) {
        runStatus = 'incomplete';
        reason = `target ${this.config.target.baseUrl} is unreachable: ${lastTransportError}`;
      }

      // Step 3: investigation.
      const allowReproduction = runStatus === 'completed' && budget.canMakeRequest();
      const persist = opts.persist ?? this.config.persistRuns ?? true;
      const outputRoot = opts.outputDir ?? this.config.outputDir ?? 'api-agent-runs';
      const artifactsDir = persist ? join(outputRoot, runId) : undefined;

      const investigation = await investigate(
        {
          runId,
          knowledge,
          redactor: this.redactor,
          mode,
          baseUrl: this.config.target.baseUrl,
          artifactsDir,
          emit: (event) => this.emit(event),
          reexecute: async (testCase) => {
            const walkMeta = testCase.meta?.['paginationWalk'] as
              | { operationId: string; spec: PaginationSpec; expectedIds: string[] }
              | undefined;
            if (walkMeta !== undefined) {
              return reWalkPagination(ctx, walkMeta, seed, operationsById);
            }
            const operation = operationsById.get(testCase.operationId);
            if (operation === undefined) {
              throw new ApiAgentError('INTERNAL_ERROR', `unknown operation ${testCase.operationId}`);
            }
            return executeTestCase(ctx, testCase, operation, {
              authProfile: (testCase.meta?.['authProfile'] as string | undefined) ?? undefined
            });
          },
          allowReproduction
        },
        history
      );
      warnings.push(...investigation.warnings);

      // Step 4: cleanup of run-created resources (mutation mode only).
      let cleanupSummary = { deleted: 0, failed: 0 };
      if (mode === 'mutation' && !aborted()) {
        cleanupSummary = await lifecycle.cleanup(async (operationId, id) => {
          const operation = operationsById.get(operationId);
          if (operation === undefined) return false;
          if (!budget.canRunTestCase() || !budget.canMakeRequest()) return false;
          const rngDelete = createRng(deriveSeed(seed, 'cleanup', id));
          const base = generateValidRequest(operation, rngDelete);
          base.pathParams = { ...base.pathParams, [this.idParamOf(operation)]: id };
          const testCase: TestCase = {
            id: `cleanup-${id}`,
            kind: 'workflow',
            name: `cleanup resource ${id}`,
            operationId,
            seed: deriveSeed(seed, 'cleanup', id),
            request: {
              method: operation.method,
              path: operation.path,
              pathParams: base.pathParams,
              query: base.query,
              headers: base.headers,
              body: base.body,
              contentType: base.contentType
            },
            assertions: [],
            priority: 100,
            meta: { cleanup: true }
          };
          const result = await executeTestCase(ctx, testCase, operation);
          history.push({ testCase, result });
          return result.response !== undefined && result.response.status >= 200 && result.response.status < 300;
        });
        if (cleanupSummary.failed > 0) {
          warnings.push(`cleanup: ${cleanupSummary.failed} run-created resources could not be deleted`);
        }
      }

      // Step 5: report + artifacts.
      const finishedAt = new Date().toISOString();
      const usage = budget.usage();
      const counters = buildCounters(plan, history, workflowOutcomes, usage);
      if (runStatus === 'completed' && history.some(h => h.result.error?.classification === 'budget-exhausted')) {
        runStatus = 'incomplete';
        reason = 'Execution budget exhausted during a test case';
      }
      const coverage = buildCoverage(knowledge, history, investigation.findings);
      const result: RunResult = {
        runId,
        status: runStatus,
        reason,
        objective,
        mode,
        environment: this.config.target.environment,
        baseUrl: this.config.target.baseUrl,
        seed,
        startedAt,
        finishedAt,
        discovery: { operations: knowledge.spec.operations.length, warnings: warnings.length },
        counters,
        findings: investigation.findings,
        coverage,
        budget: { configured: budget.configured(), usage },
        warnings,
        artifacts: { dir: artifactsDir ?? '', files: [] }
      };

      if (artifactsDir !== undefined) {
        const report = buildRunReport(result, {
          subgoals: plan.subgoals.map((s) => s.text),
          knowledgeSummary: {
            resources: knowledge.resources.length,
            dependencies: knowledge.dependencies.length,
            invariants: knowledge.invariants.length
          }
        });
        const written = await writeArtifacts({
          dir: artifactsDir,
          report,
          history,
          manifestExtras: {
            specInfo: {
              title: knowledge.spec.specInfo.title,
              version: knowledge.spec.specInfo.version,
              format: knowledge.spec.specInfo.format
            },
            specSource: String(input.discovery?.specification ?? input.discovery?.routeCatalog ?? 'inline'),
            agentVersion: AGENT_VERSION
          }
        });
        result.artifacts = { dir: artifactsDir, files: written.files };
        this.reports.set(runId, report);
        this.runDirs.set(runId, artifactsDir);
      }

      this.emit({
        type: 'run.completed',
        at: finishedAt,
        runId,
        data: {
          status: runStatus,
          findings: investigation.findings.length,
          confirmed: investigation.findings.filter((f) => f.classification === 'CONFIRMED').length,
          tests: history.length,
          requests: budget.usage().requests
        }
      });
      return result;
    } catch (err) {
      const structured = toStructuredError(err);
      this.emit({
        type: 'run.failed',
        at: new Date().toISOString(),
        runId,
        data: { code: structured.code, message: structured.message }
      });
      throw structured;
    }
  }

  async getReport(runId: string): Promise<RunReport> {
    const memory = this.reports.get(runId);
    if (memory !== undefined) return memory;
    const dir = this.runDirs.get(runId) ?? join(this.config.outputDir ?? 'api-agent-runs', runId);
    try {
      const text = await readFile(join(dir, 'report.json'), 'utf8');
      return JSON.parse(text) as RunReport;
    } catch {
      throw new ApiAgentError('NOT_FOUND', `No report found for run '${runId}' (looked in ${dir})`);
    }
  }

  async replay(runId: string, opts: { baseUrl?: string; signal?: AbortSignal } = {}): Promise<ReplayOutcome> {
    const dir = this.runDirs.get(runId) ?? join(this.config.outputDir ?? 'api-agent-runs', runId);
    let manifest: { specSource?: string; target?: { baseUrl?: string } };
    try {
      manifest = JSON.parse(await readFile(join(dir, 'run-manifest.json'), 'utf8')) as { specSource?: string; target?: { baseUrl?: string } };
    } catch {
      throw new ApiAgentError('REPLAY_ERROR', `No run-manifest.json for run '${runId}' (looked in ${dir})`);
    }
    if (manifest.specSource === undefined || manifest.specSource === 'inline') {
      throw new ApiAgentError('REPLAY_ERROR', 'Replay requires a spec file source recorded in the run manifest');
    }

    const regressionFiles = (await readdir(join(dir, 'regressions'))).filter((f) => f.endsWith('.json'));
    if (!regressionFiles.length) return { runId, cases: [], passed: 0, failed: 0, skipped: 0 };
    const { createRegressionExecutor } = await import('./regressionExecutor.js');
    const replayConfig: AgentConfig = {
      ...this.config,
      target: {
        ...this.config.target,
        baseUrl: opts.baseUrl ?? manifest.target?.baseUrl ?? this.config.target.baseUrl
      }
    };
    const executor = createRegressionExecutor({
      config: replayConfig,
      specification: manifest.specSource,
      signal: opts.signal
    });

    const cases: ReplayOutcome['cases'] = [];
    for (const file of regressionFiles) {
      const regression = JSON.parse(await readFile(join(dir, 'regressions', file), 'utf8')) as Parameters<
        RegressionExecutorLike['run']
      >[0];
      const outcome = await executor.run(regression);
      cases.push({ name: outcome.name, passed: outcome.passed, skipped: outcome.skipped, failure: outcome.failure });
    }

    return {
      runId,
      cases,
      passed: cases.filter((c) => c.passed).length,
      skipped: cases.filter((c) => c.skipped).length,
      failed: cases.filter((c) => !c.passed && !c.skipped).length
    };
  }

  // -----------------------------------------------------------------------
  // Case construction helpers
  // -----------------------------------------------------------------------

  private idParamOf(operation: ApiOperation): string {
    const match = /\{([^{}]+)\}/.exec(operation.path);
    return match?.[1] ?? 'id';
  }

  private buildOperationCases(
    operation: ApiOperation,
    categories: Array<TestCase['kind']>,
    seed: number,
    budget: BudgetManager,
    knowledge: ApiKnowledge
  ): TestCase[] {
    const cases: TestCase[] = [];
    let caseIndex = 0;
    const nextSeed = (): number => deriveSeed(seed, 'case', operation.id, caseIndex++);

    const hasPathParams = /\{[^{}]+\}/.test(operation.path);
    const documents404 = Object.keys(operation.responses).some((k) => k === '404' || k === '410' || k === '4XX');

    const push = (testCase: TestCase): void => {
      if (cases.length < remainingCaseBudget(budget)) cases.push(testCase);
    };

    for (const category of categories) {
      if (category === 'positive') {
        const rngCase = createRng(nextSeed());
        const request = toPlanned(operation, generateValidRequest(operation, rngCase));
        push({
          id: `tc-${operation.id}-pos-${caseIndex}`,
          kind: 'positive',
          name: `${operation.method} ${operation.path} valid request`,
          operationId: operation.id,
          seed: nextSeed(),
          request,
          assertions: positiveAssertions(operation, { allowNotFound: hasPathParams && documents404 }),
          priority: 20
        });
        // Enum coverage for documented query enums (bounded, deterministic).
        for (const param of operation.parameters) {
          if (param.in !== 'query' || param.schema?.['enum'] === undefined) continue;
          const enumValues = (param.schema['enum'] as Array<string | number>).slice(0, 4);
          for (const value of enumValues) {
            const enumRequest = generateValidRequest(operation, createRng(nextSeed()));
            enumRequest.query = { ...enumRequest.query, [param.name]: value };
            push({
              id: `tc-${operation.id}-enum-${param.name}-${String(value)}-${caseIndex}`,
              kind: 'positive',
              name: `${operation.method} ${operation.path} ${param.name}=${String(value)}`,
              operationId: operation.id,
              seed: nextSeed(),
              request: toPlanned(operation, enumRequest),
              assertions: positiveAssertions(operation, { allowNotFound: hasPathParams && documents404 }),
              priority: 20
            });
          }
        }
        // Role-specific positive variants for secured operations.
        for (const role of this.config.roles ?? []) {
          if (role.auth === undefined) continue;
          if (role.deniedTags !== undefined && role.deniedTags.some((tag) => operation.tags.includes(tag))) continue;
          if (role.allowedTags !== undefined && !role.allowedTags.some((tag) => operation.tags.includes(tag))) continue;
          push({
            id: `tc-${operation.id}-role-${role.name}-${caseIndex}`,
            kind: 'positive',
            name: `${operation.method} ${operation.path} as role '${role.name}'`,
            operationId: operation.id,
            seed: nextSeed(),
            request: toPlanned(operation, generateValidRequest(operation, createRng(nextSeed()))),
            assertions: positiveAssertions(operation, { allowNotFound: hasPathParams && documents404 }),
            priority: 25,
            meta: { authProfile: role.auth }
          });
        }
      } else if (category === 'negative') {
        const base = generateValidRequest(operation, createRng(nextSeed()));
        const negatives = generateNegativeCases(operation, base, createRng(nextSeed()), { maxCases: 8 });
        for (const negative of negatives) {
          push({
            id: `tc-${operation.id}-neg-${caseIndex}`,
            kind: 'negative',
            name: `${operation.method} ${operation.path} rejects ${negative.violation.kind} (${negative.violation.field})`,
            operationId: operation.id,
            seed: nextSeed(),
            request: toPlanned(operation, negative.request),
            assertions: negativeAssertions(negative.violation.documented),
            violation: negative.violation,
            priority: 40
          });
        }
      } else if (category === 'boundary') {
        const base = generateValidRequest(operation, createRng(nextSeed()));
        const boundaries = generateBoundaryCases(operation, base, { maxCases: 6 });
        for (const boundary of boundaries) {
          const assertions =
            boundary.expectation === 'reject'
              ? negativeAssertions(boundary.violation?.documented ?? true)
              : boundary.expectation === 'accept'
                ? positiveAssertions(operation, { allowNotFound: hasPathParams && documents404 })
                : [{ type: 'status-in' as const, statuses: [], description: 'probe: status observed only', severity: 'info' as const }];
          push({
            id: `tc-${operation.id}-bnd-${caseIndex}`,
            kind: 'boundary',
            name: `${operation.method} ${operation.path} boundary ${boundary.valueDescription} (${boundary.field})`,
            operationId: operation.id,
            seed: nextSeed(),
            request: toPlanned(operation, boundary.request),
            assertions,
            violation: boundary.violation,
            priority: 50
          });
        }
      } else if (category === 'property') {
        const variations = generatePropertyVariations(operation, nextSeed(), 3);
        for (const variation of variations) {
          push({
            id: `tc-${operation.id}-prop-${caseIndex}`,
            kind: 'property',
            name: `${operation.method} ${operation.path} property variation`,
            operationId: operation.id,
            seed: nextSeed(),
            request: toPlanned(operation, variation),
            assertions: positiveAssertions(operation, { allowNotFound: hasPathParams && documents404 }),
            priority: 60
          });
        }
      }
    }
    void knowledge;
    return cases;
  }

  private buildAuthCases(operation: ApiOperation, seed: number, budget: BudgetManager): TestCase[] {
    const cases: TestCase[] = [];
    const forbidden = Array.from({ length: 30 }, (_, i) => 200 + i);
    const documented401 = Object.keys(operation.responses).some((k) => k === '401' || k === '4XX');
    let caseIndex = 0;

    // Anonymous access must be rejected.
    const request = toPlanned(operation, generateValidRequest(operation, createRng(deriveSeed(seed, 'auth-anon', operation.id))));
    cases.push({
      id: `tc-${operation.id}-auth-anon`,
      kind: 'auth',
      name: `${operation.method} ${operation.path} rejects anonymous access`,
      operationId: operation.id,
      seed: deriveSeed(seed, 'auth-anon', operation.id, caseIndex++),
      request,
      assertions: [
        {
          type: 'not-status',
          statuses: forbidden,
          description: 'unauthenticated requests to a secured operation must not succeed',
          severity: 'defect'
        },
        {
          type: 'status-in',
          statuses: documented401 ? [401, 403] : [],
          description: 'expected rejection status for unauthenticated access',
          severity: 'info'
        }
      ],
      priority: 25,
      meta: { authProfile: 'anonymous' }
    });

    // Role denial expectations (documented 403).
    for (const role of this.config.roles ?? []) {
      if (role.auth === undefined || role.deniedTags === undefined) continue;
      if (!role.deniedTags.some((tag) => operation.tags.includes(tag))) continue;
      if (!Object.keys(operation.responses).some((k) => k === '403' || k === '4XX')) continue;
      if (cases.length >= remainingCaseBudget(budget)) break;
      cases.push({
        id: `tc-${operation.id}-auth-role-${role.name}`,
        kind: 'auth',
        name: `${operation.method} ${operation.path} denies role '${role.name}'`,
        operationId: operation.id,
        seed: deriveSeed(seed, 'auth-role', role.name, operation.id),
        request: toPlanned(operation, generateValidRequest(operation, createRng(deriveSeed(seed, 'auth-role', role.name, operation.id)))),
        assertions: [
          {
            type: 'status-in',
            statuses: [403],
            description: `role '${role.name}' must be denied (403) on ${operation.tags.join('/')}`,
            severity: 'defect'
          }
        ],
        priority: 25,
        meta: { authProfile: role.auth }
      });
    }
    return cases;
  }

  private buildUnknownIdProbe(operation: ApiOperation, seed: number, lifecycle: ResourceLifecycle): TestCase | undefined {
    const rng = createRng(deriveSeed(seed, 'probe', operation.id));
    const base = generateValidRequest(operation, rng);
    const idParam = this.idParamOf(operation);
    const statuses: number[] = [];
    for (const key of Object.keys(operation.responses)) {
      if (key === '404') statuses.push(404);
      if (key === '410') statuses.push(410);
      if (key === '4XX' && !statuses.includes(404)) statuses.push(404, 422);
    }
    if (statuses.length === 0) return undefined;
    let candidate = uuidV4(rng);
    let guard = 0;
    while (lifecycle.owns(candidate) && guard < 5) {
      candidate = uuidV4(rng);
      guard += 1;
    }
    base.pathParams = { ...base.pathParams, [idParam]: candidate };
    return {
      id: `tc-${operation.id}-probe-unknown`,
      kind: 'consistency',
      name: `${operation.method} ${operation.path} unknown identifier returns 404`,
      operationId: operation.id,
      seed: deriveSeed(seed, 'probe', operation.id),
      request: toPlanned(operation, base),
      assertions: [
        {
          type: 'status-in',
          statuses,
          description: 'unknown resource identifiers must produce the documented not-found status',
          severity: 'defect'
        }
      ],
      priority: 35
    };
  }

  /** The listing with required parameters only. */
  private buildPlainListing(operation: ApiOperation, seed: number): TestCase {
    const caseSeed = deriveSeed(seed, 'plain-listing', operation.id);
    const base = generateValidRequest(operation, createRng(caseSeed));
    const required = new Set(operation.parameters.filter((param) => param.required).map((param) => param.name));
    base.query = Object.fromEntries(Object.entries(base.query ?? {}).filter(([key]) => required.has(key)));
    return {
      id: `tc-${operation.id}-plain-listing`,
      kind: 'consistency',
      name: `${operation.method} ${operation.path} without filters`,
      operationId: operation.id,
      seed: caseSeed,
      request: toPlanned(operation, base),
      assertions: positiveAssertions(operation),
      priority: 45
    };
  }

  /** A record the API itself lists must open with a documented success, never with a 404. */
  private buildObservedDetailCases(operation: ApiOperation, seed: number, listed: Map<string, Array<Record<string, unknown>>>): TestCase[] {
    const params = operation.path.match(/\{[^{}]+\}/g) ?? [];
    // Nested paths need the parent's id too, which a flat listing does not prove.
    if (params.length !== 1 || !operation.path.endsWith(params[0]!)) return [];
    const param = params[0]!.slice(1, -1);
    return (listed.get(collectionPathOf(operation.path)) ?? []).flatMap((record, index) => {
      const id = record[param] ?? record['id'];
      if (typeof id !== 'string' && typeof id !== 'number') return [];
      const caseSeed = deriveSeed(seed, 'observed', operation.id, index);
      const base = generateValidRequest(operation, createRng(caseSeed));
      base.pathParams = { ...base.pathParams, [param]: String(id) };
      return [{
        id: `tc-${operation.id}-observed-${index}`,
        kind: 'consistency' as const,
        name: `${operation.method} ${operation.path} opens a listed record`,
        operationId: operation.id,
        seed: caseSeed,
        request: toPlanned(operation, base),
        assertions: positiveAssertions(operation),
        priority: 45,
        meta: { listedRecord: true }
      }];
    });
  }

  private buildSortCases(operation: ApiOperation, seed: number, budget: BudgetManager): TestCase[] {
    const sortParam = operation.parameters.find(
      (p) => p.in === 'query' && (p.name === 'sort' || p.name === 'orderBy' || p.name === 'order') && p.schema?.['enum'] !== undefined
    );
    if (sortParam === undefined) return [];
    const enumValues = (sortParam.schema?.['enum'] as Array<string | number> | undefined) ?? [];
    const cases: TestCase[] = [];
    let caseIndex = 0;
    for (const value of enumValues.slice(0, 3)) {
      if (cases.length >= remainingCaseBudget(budget)) break;
      const rngCase = createRng(deriveSeed(seed, 'sort', operation.id, String(value)));
      const base = generateValidRequest(operation, rngCase);
      base.query = { ...base.query, [sortParam.name]: value };
      cases.push({
        id: `tc-${operation.id}-sort-${caseIndex}`,
        kind: 'consistency',
        name: `${operation.method} ${operation.path} sorted by ${sortParam.name}=${String(value)}`,
        operationId: operation.id,
        seed: deriveSeed(seed, 'sort', operation.id, String(value)),
        request: toPlanned(operation, base),
        assertions: [
          ...positiveAssertions(operation),
          {
            type: 'sorted-monotonic',
            fields: { sortParam: sortParam.name, sortKey: String(value), order: 'asc' },
            description: `listing must be sorted by '${String(value)}' when ${sortParam.name}=${String(value)}`,
            severity: 'defect'
          }
        ],
        priority: 30
      });
      caseIndex += 1;
    }
    return cases;
  }

  private async runPaginationWalk(
    ctx: ExecutorContext,
    operation: ApiOperation,
    knowledge: ApiKnowledge,
    lifecycle: ResourceLifecycle,
    history: HistoryEntry[],
    seed: number,
    executeAndRecord: (testCase: TestCase, operation: ApiOperation) => Promise<TestCaseResult>
  ): Promise<void> {
    if (operation.pagination === undefined) return;
    const spec = operation.pagination;
    const collectionPath = collectionPathOf(operation.path);
    const expectedIds = lifecycle
      .all()
      .filter((r) => collectionPathOf(r.pathTemplate) === collectionPath && !r.deleted)
      .map((r) => r.id);
    const maxPages = Math.min(spec.maxPages ?? 5, 10);

    let walkTestCase: TestCase | undefined;
    let firstResult: TestCaseResult | undefined;
    let page = 0;

    const outcome = await walkPagination({
      operation,
      spec,
      expectedIds,
      maxPages,
      sendQuery: async (query) => {
        page += 1;
        const rngCase = createRng(deriveSeed(seed, 'pagination', operation.id, page));
        const base = generateValidRequest(operation, rngCase);
        // Pages must differ ONLY in the pagination params: drop optional
        // ordering/filtering params so pages are comparable.
        const requiredParams = new Set(operation.parameters.filter((param) => param.required).map((param) => param.name));
        base.query = Object.fromEntries(
          Object.entries(base.query ?? {}).filter(([key]) => requiredParams.has(key))
        );
        base.query = { ...base.query, ...query };
        const testCase: TestCase = {
          id: `tc-${operation.id}-page-${page}`,
          kind: 'consistency',
          name: `${operation.method} ${operation.path} page ${page}`,
          operationId: operation.id,
          seed: deriveSeed(seed, 'pagination', operation.id, page),
          request: toPlanned(operation, base),
          assertions: [],
          priority: 30
        };
        const result = await executeAndRecord(testCase, operation);
        if (firstResult === undefined) {
          firstResult = result;
          walkTestCase = testCase;
        }
        return { status: result.response?.status ?? 0, body: result.response?.body };
      }
    });

    if (walkTestCase !== undefined && firstResult !== undefined && firstResult.response !== undefined) {
      const assertions: TestCase['assertions'] = [];
      if (outcome.duplicateIds.length > 0) {
        assertions.push({
          type: 'pagination-no-duplicates',
          description: `pages must not repeat records (duplicates: ${outcome.duplicateIds.slice(0, 5).join(', ')})`,
          severity: 'defect'
        });
      }
      if (outcome.completed && expectedIds.length > 0 && outcome.missingExpectedIds.length > 0) {
        assertions.push({
          type: 'pagination-completeness',
          fields: { expectedId: outcome.missingExpectedIds[0] },
          description: `created resources must appear in the listing (missing: ${outcome.missingExpectedIds.slice(0, 5).join(', ')})`,
          severity: 'defect'
        });
      }
      // Evaluate walk assertions against the first page's response and
      // attach results to a synthesized walk summary case.
      const walkCase: TestCase = {
        ...walkTestCase,
        id: `tc-${operation.id}-pagination-walk`,
        name: `${operation.method} ${operation.path} pagination walk (${outcome.pages} pages)`,
        assertions,
        meta: { paginationWalk: { operationId: operation.id, spec, expectedIds } }
      };
      const results = walkAssertionResults(outcome, expectedIds);
      if (results.length > 0) {
        const walkResult: TestCaseResult = {
          testCaseId: walkCase.id,
          operationId: operation.id,
          status: results.some((r) => r.outcome === 'failed') ? 'failed' : 'passed',
          response: firstResult.response,
          assertions: results,
          startedAt: firstResult.startedAt,
          finishedAt: new Date().toISOString(),
          attempts: 1
        };
        history.push({ testCase: walkCase, result: walkResult });
      }
    }
    if (!outcome.completed && outcome.abortedReason !== undefined) {
      history.push({
        testCase: {
          id: `tc-${operation.id}-pagination-walk`,
          kind: 'consistency',
          name: `${operation.method} ${operation.path} pagination walk`,
          operationId: operation.id,
          seed: seed,
          request: { method: operation.method, path: operation.path },
          assertions: [],
          priority: 30
        },
        result: {
          testCaseId: `tc-${operation.id}-pagination-walk`,
          operationId: operation.id,
          status: 'skipped',
          assertions: [],
          error: { code: 'PAGINATION_INCOMPLETE', message: outcome.abortedReason, classification: 'agent-error' },
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          attempts: outcome.requestCount
        }
      });
    }
    void knowledge;
    void ctx;
  }
}

function walkAssertionResults(
  outcome: { duplicateIds: string[]; missingExpectedIds: string[]; pages: number; idField?: string },
  expectedIds: string[]
): TestCaseResult['assertions'] {
  const results: Array<AssertionResult> = [];
  if (outcome.duplicateIds.length > 0) {
    results.push({
      assertion: {
        type: 'pagination-no-duplicates',
        description: `pages must not repeat records (duplicates: ${outcome.duplicateIds.slice(0, 5).join(', ')})`,
        severity: 'defect'
      },
      outcome: 'failed',
      message: `duplicate records across pages: ${outcome.duplicateIds.slice(0, 5).join(', ')}`,
      expected: 'each record appears exactly once',
      actual: `${outcome.duplicateIds.length} duplicate ids`,
      subject: `pagination:${outcome.idField ?? 'id'}`
    });
  }
  if (expectedIds.length > 0) {
    results.push({
      assertion: {
        type: 'pagination-completeness',
        fields: { expectedId: expectedIds[0] },
        description: 'created resources must appear in the listing',
        severity: 'defect'
      },
      outcome: outcome.missingExpectedIds.length > 0 ? 'failed' : 'passed',
      message:
        outcome.missingExpectedIds.length > 0
          ? `created resources missing from listing: ${outcome.missingExpectedIds.slice(0, 5).join(', ')}`
          : 'all created resources present in listing',
      expected: `listing contains ${expectedIds.join(', ')}`,
      actual: outcome.missingExpectedIds.length > 0 ? `missing ${outcome.missingExpectedIds.length}` : 'complete',
      subject: 'pagination:completeness'
    });
  }
  return results;
}

async function reWalkPagination(
  ctx: ExecutorContext,
  walkMeta: { operationId: string; spec: PaginationSpec; expectedIds: string[] },
  seed: number,
  operationsById: Map<string, ApiOperation>
): Promise<TestCaseResult> {
  const operation = operationsById.get(walkMeta.operationId);
  const startedAt = new Date().toISOString();
  if (operation === undefined) {
    return {
      testCaseId: 'rewalk',
      operationId: walkMeta.operationId,
      status: 'errored',
      assertions: [],
      error: { code: 'INTERNAL_ERROR', message: 'unknown operation for pagination re-walk', classification: 'agent-error' },
      startedAt,
      finishedAt: new Date().toISOString(),
      attempts: 0
    };
  }
  let page = 0;
  const outcome = await walkPagination({
    operation,
    spec: walkMeta.spec,
    expectedIds: walkMeta.expectedIds,
    maxPages: Math.min(walkMeta.spec.maxPages ?? 5, 10),
    sendQuery: async (query) => {
      page += 1;
      const rngCase = createRng(deriveSeed(seed, 'rewalk', walkMeta.operationId, page));
      const base = generateValidRequest(operation, rngCase);
      const requiredParams = new Set(operation.parameters.filter((param) => param.required).map((param) => param.name));
      base.query = Object.fromEntries(
        Object.entries(base.query ?? {}).filter(([key]) => requiredParams.has(key))
      );
      base.query = { ...base.query, ...query };
      const pageCase: TestCase = {
        id: `rewalk-${walkMeta.operationId}-${page}`,
        kind: 'consistency',
        name: `reproduction page ${page}`,
        operationId: operation.id,
        seed: deriveSeed(seed, 'rewalk', walkMeta.operationId, page),
        request: toPlanned(operation, base),
        assertions: [],
        priority: 30
      };
      const result = await executeTestCase(ctx, pageCase, operation);
      return { status: result.response?.status ?? 0, body: result.response?.body };
    }
  });
  const assertions = walkAssertionResults(outcome, walkMeta.expectedIds);
  return {
    testCaseId: `rewalk-${walkMeta.operationId}`,
    operationId: walkMeta.operationId,
    status: assertions.some((a) => a.outcome === 'failed') ? 'failed' : 'passed',
    assertions,
    startedAt,
    finishedAt: new Date().toISOString(),
    attempts: page
  };
}

function remainingCaseBudget(budget: BudgetManager): number {
  if (budget.configured().maxTestCases === undefined) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, budget.configured().maxTestCases as number - budget.usage().testCases);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function toPlanned(operation: ApiOperation, request: GeneratedRequest): TestCase['request'] {
  return {
    method: operation.method,
    path: operation.path,
    pathParams: request.pathParams,
    query: request.query,
    headers: request.headers,
    body: request.body,
    contentType: request.contentType
  };
}

function buildCounters(plan: TestPlan, history: HistoryEntry[], workflowOutcomes: WorkflowRunOutcome[], usage: ReturnType<BudgetManager['usage']>): RunCounters {
  const statuses = history.map((h) => h.result.status);
  const assertionResults = history.flatMap((h) => h.result.assertions);
  return {
    testsPlanned: plan.items.length,
    testsGenerated: history.length,
    testsExecuted: history.filter((h) => h.result.status !== 'skipped' && h.result.status !== 'blocked').length,
    testsPassed: statuses.filter((s) => s === 'passed').length,
    testsFailed: statuses.filter((s) => s === 'failed').length,
    testsErrored: statuses.filter((s) => s === 'errored').length,
    testsBlocked: statuses.filter((s) => s === 'blocked').length,
    testsSkipped: statuses.filter((s) => s === 'skipped').length,
    assertions: assertionResults.length,
    assertionsPassed: assertionResults.filter((a) => a.outcome === 'passed').length,
    assertionsFailed: assertionResults.filter((a) => a.outcome === 'failed').length,
    requests: usage.requests,
    responseBytes: usage.responseBytes,
    retries: usage.retries,
    workflowsExecuted: workflowOutcomes.length
  };
}

function buildCoverage(knowledge: ApiKnowledge, history: HistoryEntry[], findings: Array<{ operation: { operationId: string } }>): OperationCoverage[] {
  const byOperation = new Map<string, HistoryEntry[]>();
  for (const entry of history) {
    const list = byOperation.get(entry.testCase.operationId) ?? [];
    list.push(entry);
    byOperation.set(entry.testCase.operationId, list);
  }
  const findingsByOperation = new Map<string, number>();
  for (const finding of findings) {
    findingsByOperation.set(finding.operation.operationId, (findingsByOperation.get(finding.operation.operationId) ?? 0) + 1);
  }
  return knowledge.spec.operations.map((op) => {
    const entries = byOperation.get(op.id) ?? [];
    const statusesSeen = [
      ...new Set(entries.map((e) => e.result.response?.status).filter((s): s is number => s !== undefined))
    ].sort((a, b) => a - b);
    return {
      operationId: op.id,
      method: op.method,
      path: op.path,
      discovered: true,
      tested: statusesSeen.length > 0,
      testCases: entries.length,
      statusesSeen,
      findings: findingsByOperation.get(op.id) ?? 0
    };
  });
}

export function createApiTestingAgent(config: unknown, opts?: { llm?: ObjectiveLlmProvider }): ApiTestingAgent {
  return new ApiTestingAgentImpl(config, opts?.llm);
}

export type { CapturedResponse };
