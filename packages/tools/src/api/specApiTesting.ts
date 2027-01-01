import { readFile } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"
import { z } from "zod"
import {
  buildApiKnowledge,
  buildNetworkGuard,
  createApiTestingAgent,
  runDiscovery,
  toStructuredError,
  type AgentConfig,
  type AgentEvent,
  type ApiKnowledge,
  type DiscoveryInput,
  type ReplayOutcome,
  type RunReport,
  type RunResult,
} from "api-testing-agent"
import { resolveInWorkspace } from "../policy/paths"
import { blockedResult, failResult, okResult, type QAToolResult, type ToolExecutionContext } from "../types"

const nonNegativeInt = z.number().int().min(0)

export const ApiBudgetSchema = z.object({
  maxRequests: nonNegativeInt.optional(),
  maxOperations: nonNegativeInt.optional(),
  maxTestCases: nonNegativeInt.optional(),
  maxDurationMs: nonNegativeInt.optional(),
  maxResponseBytes: nonNegativeInt.optional(),
  maxConcurrency: nonNegativeInt.optional(),
  maxRetries: nonNegativeInt.optional(),
  maxLlmCalls: nonNegativeInt.optional(),
  maxCostUsd: z.number().min(0).optional(),
}).strict()

const authLabel = z.string().min(1).optional()
export const ApiAuthProfileSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bearer"), tokenEnv: z.string().min(1), tokenPrefix: z.string().optional(), label: authLabel }).strict(),
  z.object({ type: z.literal("apiKey"), in: z.enum(["header", "query", "cookie"]), name: z.string().min(1), valueEnv: z.string().min(1), label: authLabel }).strict(),
  z.object({ type: z.literal("basic"), usernameEnv: z.string().min(1), passwordEnv: z.string().min(1), label: authLabel }).strict(),
  z.object({ type: z.literal("header"), headerName: z.string().min(1), valueEnv: z.string().min(1), label: authLabel }).strict(),
  z.object({
    type: z.literal("oauth2"),
    flow: z.literal("client_credentials"),
    tokenUrl: z.string().url(),
    clientIdEnv: z.string().min(1),
    clientSecretEnv: z.string().min(1),
    scopes: z.array(z.string()).optional(),
    tokenPath: z.string().optional(),
    authStyle: z.enum(["basic-header", "body"]).optional(),
    label: authLabel,
  }).strict(),
  z.object({
    type: z.literal("login"),
    loginPath: z.string().min(1),
    method: z.string().optional(),
    usernameEnv: z.string().min(1),
    passwordEnv: z.string().min(1),
    tokenPath: z.string().optional(),
    tokenPrefix: z.string().optional(),
    label: authLabel,
  }).strict(),
  z.object({
    type: z.literal("cookie"),
    cookieName: z.string().min(1),
    cookieValueEnv: z.string().min(1).optional(),
    loginPath: z.string().min(1).optional(),
    method: z.string().optional(),
    usernameEnv: z.string().min(1).optional(),
    passwordEnv: z.string().min(1).optional(),
    label: authLabel,
  }).strict(),
])

export const ApiRoleSchema = z.object({
  name: z.string().min(1),
  auth: z.string().min(1).optional(),
  allowedTags: z.array(z.string()).optional(),
  deniedTags: z.array(z.string()).optional(),
  description: z.string().optional(),
}).strict()

export const ApiRouteCatalogSchema = z.object({
  operations: z.array(z.object({
    method: z.string(),
    path: z.string().startsWith("/"),
    operationId: z.string().optional(),
    tag: z.string().optional(),
  }).strict()),
}).strict()

const executionFields = {
  environment: z.enum(["local", "test", "staging", "production"]).optional(),
  allowedOrigins: z.array(z.string().min(1)).optional(),
  allowLoopback: z.boolean().optional(),
  allowPrivateNetwork: z.boolean().optional(),
  requestTimeoutMs: nonNegativeInt.optional(),
  requestsPerSecond: z.number().min(0).optional(),
  auth: ApiAuthProfileSchema.optional(),
  authProfiles: z.array(ApiAuthProfileSchema).optional(),
  roles: z.array(ApiRoleSchema).optional(),
}

export const ApiSpecRunSchema = z.object({
  baseUrl: z.string().url(),
  specification: z.string().min(1).optional(),
  specificationInline: z.unknown().optional(),
  routeCatalog: z.union([z.string().min(1), ApiRouteCatalogSchema]).optional(),
  objective: z.string().min(1).optional(),
  includeMutations: z.boolean().optional(),
  seed: nonNegativeInt.optional(),
  budgets: ApiBudgetSchema.optional(),
  outputDir: z.string().min(1).optional(),
  persist: z.boolean().optional(),
  ...executionFields,
}).strict()

export const ApiStoredRunSchema = z.object({
  runId: z.string().regex(/^run-[A-Za-z0-9-]+$/),
  outputDir: z.string().min(1).optional(),
}).strict()

export const ApiReplaySchema = ApiStoredRunSchema.extend({
  baseUrl: z.string().url().optional(),
  includeMutations: z.boolean().optional(),
  ...executionFields,
}).strict()

export interface ApiSpecDiscoveryInput {
  specification?: string
  specificationInline?: unknown
  routeCatalog?: string | z.infer<typeof ApiRouteCatalogSchema>
  baseUrl?: string
  allowedOrigins?: string[]
  allowLoopback?: boolean
  allowPrivateNetwork?: boolean
}

export interface ApiSpecDiscoveryData {
  engine: "api-testing-agent"
  count: number
  routes: Array<{ id: string; method: string; path: string; operationId?: string; tags: string[]; secured: boolean }>
  knowledge: ApiKnowledge
  warnings: string[]
}

export type ApiSpecRunInput = z.infer<typeof ApiSpecRunSchema>
export type ApiSpecRunData = RunResult & { summary: string; confirmed: number }
export type ApiStoredRunInput = z.infer<typeof ApiStoredRunSchema>
export type ApiReplayInput = z.infer<typeof ApiReplaySchema>

function outputRoot(ctx: ToolExecutionContext, requested?: string): string {
  if (!requested) return join(ctx.runsDir ?? ctx.stateDir, "api")
  return isAbsolute(requested) ? requested : resolve(ctx.workspaceRoot, requested)
}

function networkConfig(input: {
  allowedOrigins?: string[]
  allowLoopback?: boolean
  allowPrivateNetwork?: boolean
  requestTimeoutMs?: number
  requestsPerSecond?: number
}): AgentConfig["network"] {
  return {
    ...(input.allowedOrigins ? { allowedOrigins: input.allowedOrigins.map(origin => new URL(origin.includes("://") ? origin : `http://${origin}`).host) } : {}),
    ...(input.allowLoopback !== undefined ? { allowLoopback: input.allowLoopback } : {}),
    ...(input.allowPrivateNetwork !== undefined ? { allowPrivateNetwork: input.allowPrivateNetwork } : {}),
    ...(input.requestTimeoutMs !== undefined ? { requestTimeoutMs: input.requestTimeoutMs } : {}),
    ...(input.requestsPerSecond !== undefined ? { requestsPerSecond: input.requestsPerSecond } : {}),
  }
}

function discoveryInput(ctx: ToolExecutionContext, input: ApiSpecDiscoveryInput): DiscoveryInput {
  if (input.specification && input.specificationInline !== undefined) {
    throw new Error("Use either specification or specificationInline, not both")
  }
  const resolveLocal = (source: string): string => {
    if (/^https?:\/\//i.test(source)) return source
    const resolved = resolveInWorkspace(ctx.workspaceRoot, source)
    if (!resolved.ok) throw new Error(resolved.reason)
    return resolved.path
  }
  return {
    ...(input.specification ? { specification: resolveLocal(input.specification) } : {}),
    ...(input.specificationInline !== undefined ? { specificationInline: input.specificationInline } : {}),
    ...(input.routeCatalog ? { routeCatalog: typeof input.routeCatalog === "string" ? resolveLocal(input.routeCatalog) : input.routeCatalog } : {}),
  }
}

async function checkRemoteDiscovery(input: ApiSpecDiscoveryInput): Promise<void> {
  if (!input.specification || !/^https?:\/\//i.test(input.specification)) return
  if (!input.baseUrl) throw new Error("A baseUrl is required to authorize a remote specification")
  const guard = buildNetworkGuard(networkConfig(input), input.baseUrl)
  await guard.checkUrl(input.specification)
}

function errorResult<T>(error: unknown, started: number): QAToolResult<T> {
  const structured = toStructuredError(error)
  return failResult(structured.code, structured.message, started)
}

export async function discoverApiSpecification(
  ctx: ToolExecutionContext,
  input: ApiSpecDiscoveryInput,
): Promise<QAToolResult<ApiSpecDiscoveryData>> {
  const started = Date.now()
  try {
    await checkRemoteDiscovery(input)
    const discovered = await runDiscovery(discoveryInput(ctx, input))
    const knowledge = buildApiKnowledge(discovered.spec)
    const warnings = discovered.spec.warnings.map(warning => `${warning.code}: ${warning.message}`)
    return okResult({
      engine: "api-testing-agent",
      count: knowledge.spec.operations.length,
      routes: knowledge.spec.operations.map(operation => ({
        id: operation.id,
        method: operation.method,
        path: operation.path,
        ...(operation.operationId ? { operationId: operation.operationId } : {}),
        tags: operation.tags,
        secured: operation.security.length > 0,
      })),
      knowledge,
      warnings,
    }, started)
  } catch (error) {
    return errorResult(error, started)
  }
}

export async function runApiSpecificationTests(
  ctx: ToolExecutionContext,
  input: ApiSpecRunInput,
): Promise<QAToolResult<ApiSpecRunData>> {
  const started = Date.now()
  try {
    if (!input.specification && input.specificationInline === undefined && !input.routeCatalog) {
      throw new Error("API testing requires specification, specificationInline, or routeCatalog")
    }
    await checkRemoteDiscovery(input)
    const agent = createApiTestingAgent({
      target: {
        baseUrl: input.baseUrl,
        environment: input.environment ?? "test",
        mode: input.includeMutations ? "mutation" : "read-only",
      },
      network: networkConfig(input),
      ...(input.auth ? { auth: input.auth } : {}),
      ...(input.authProfiles ? { authProfiles: input.authProfiles } : {}),
      ...(input.roles ? { roles: input.roles } : {}),
      outputDir: outputRoot(ctx, input.outputDir),
      persistRuns: input.persist ?? true,
    } satisfies AgentConfig)
    if (ctx.onApiEvent) {
      for (const event of ["run.started", "discovery.completed", "plan.created", "request.completed", "finding.detected", "budget.exhausted", "run.completed"] as const) {
        agent.on(event, (event: AgentEvent) => ctx.onApiEvent?.(event))
      }
    }
    const result = await agent.run({
      discovery: discoveryInput(ctx, input),
      ...(input.objective ? { objective: input.objective } : {}),
    }, {
      seed: input.seed ?? 42,
      ...(input.budgets ? { budgets: input.budgets } : {}),
      persist: input.persist ?? true,
      outputDir: outputRoot(ctx, input.outputDir),
    })
    const confirmed = result.findings.filter(finding => finding.classification === "CONFIRMED").length
    const tested = result.coverage.filter(operation => operation.tested).length
    return okResult({
      ...result,
      confirmed,
      summary: `${result.reason ? `${result.reason}. ` : ""}${result.counters.testsPassed} passed, ${result.counters.testsFailed} failed, ${result.counters.testsErrored} errored, ${confirmed} confirmed defects, ${tested}/${result.coverage.length} operations covered`,
    }, started)
  } catch (error) {
    return errorResult(error, started)
  }
}

interface StoredManifest {
  target: { baseUrl: string; environment: AgentConfig["target"]["environment"]; mode: AgentConfig["target"]["mode"] }
}

async function storedAgent(ctx: ToolExecutionContext, input: ApiStoredRunInput) {
  if (!/^run-[A-Za-z0-9-]+$/.test(input.runId)) throw new Error("Invalid API run id")
  const outputDir = outputRoot(ctx, input.outputDir)
  const manifest = JSON.parse(await readFile(join(outputDir, input.runId, "run-manifest.json"), "utf8")) as StoredManifest
  return {
    manifest,
    outputDir,
    agent: createApiTestingAgent({
      target: manifest.target,
      outputDir,
      persistRuns: true,
    } satisfies AgentConfig),
  }
}

export async function getApiSpecificationReport(
  ctx: ToolExecutionContext,
  input: ApiStoredRunInput,
): Promise<QAToolResult<RunReport>> {
  const started = Date.now()
  try {
    const { agent } = await storedAgent(ctx, input)
    return okResult(await agent.getReport(input.runId), started)
  } catch (error) {
    return errorResult(error, started)
  }
}

export async function replayApiSpecificationRegressions(
  ctx: ToolExecutionContext,
  input: ApiReplayInput,
): Promise<QAToolResult<ReplayOutcome & { status: "RED" | "GREEN" | "INCOMPLETE" }>> {
  const started = Date.now()
  try {
    if (!/^run-[A-Za-z0-9-]+$/.test(input.runId)) throw new Error("Invalid API run id")
    const outputDir = outputRoot(ctx, input.outputDir)
    const manifest = JSON.parse(await readFile(join(outputDir, input.runId, "run-manifest.json"), "utf8")) as StoredManifest
    if (manifest.target.mode === "mutation" && !input.includeMutations) {
      return blockedResult("mutation_blocked", "Replaying mutation regressions requires includeMutations=true", started)
    }
    const agent = createApiTestingAgent({
      target: { ...manifest.target, baseUrl: input.baseUrl ?? manifest.target.baseUrl },
      network: networkConfig(input),
      ...(input.auth ? { auth: input.auth } : {}),
      ...(input.authProfiles ? { authProfiles: input.authProfiles } : {}),
      ...(input.roles ? { roles: input.roles } : {}),
      outputDir,
      persistRuns: true,
    } satisfies AgentConfig)
    const outcome = await agent.replay(input.runId, { ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}) })
    return okResult({ ...outcome, status: outcome.failed > 0 ? "RED" : outcome.passed > 0 ? "GREEN" : "INCOMPLETE" }, started)
  } catch (error) {
    return errorResult(error, started)
  }
}
