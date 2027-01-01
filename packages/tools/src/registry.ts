import { z } from "zod"
import type { Risk } from "@uta/core"
import { runCommand, commandStatus, commandOutput, commandCancel, commandList } from "./command/runner"
import {
  gitStatus, gitDiff, gitLog, gitShow, gitBranches, gitChangedFiles, gitCompareRevisions,
  gitBlame, gitFileHistory, gitRepositoryInfo,
} from "./git/gitTools"
import { fileList, fileRead, fileStat, textSearch, artifactWrite } from "./files/fileTools"
import {
  memoryStore, memorySearch, memoryGet, memoryUpdate, memoryForget, memoryList, memoryCheckpoint, memoryRestore,
} from "./memory/qaMemory"
import { webRead, webSearch } from "./web/exa"
import { discoverTestCommands, selectTestsForChanges, parseTestOutput } from "./testRunner/discover"
import { processStart, processStatus, processStop, processList, processCleanupOwned } from "./process/autProcess"
import { httpRequest } from "./api/httpClient"
import { executeApiTests, generateApiTests } from "./api/apiTesting"
import {
  ApiReplaySchema,
  ApiRouteCatalogSchema,
  ApiSpecRunSchema,
  ApiStoredRunSchema,
  discoverApiSpecification,
  getApiSpecificationReport,
  replayApiSpecificationRegressions,
  runApiSpecificationTests,
} from "./api/specApiTesting"
import { scanRepository } from "@uta/code-intel"
import type { QAToolDefinition, QAToolResult, ToolExecutionContext } from "./types"

export type RegisteredTool = QAToolDefinition<z.ZodTypeAny, unknown>

function def(tool: {
  name: string
  description: string
  inputSchema: z.ZodTypeAny
  risk: Risk
  run: (input: any, ctx: ToolExecutionContext) => Promise<QAToolResult>
}): RegisteredTool {
  return tool as unknown as RegisteredTool
}

export function createQATools(): RegisteredTool[] {
  return [
    def({
      name: "command_run",
      description: "Run an authorized local command with argv spawn (shell off by default). Returns structured stdout/stderr/exitCode.",
      risk: "reversible" as Risk,
      inputSchema: z.object({
        executable: z.string().min(1),
        args: z.array(z.string()).optional(),
        cwd: z.string().optional(),
        timeoutMs: z.number().int().positive().optional(),
        env: z.record(z.string()).optional(),
        shell: z.boolean().optional(),
        purpose: z.string().optional(),
        background: z.boolean().optional(),
      }),
      run: (input, ctx) => runCommand(input, ctx),
    }),
    def({
      name: "command_status",
      description: "Poll a UTA-managed process handle.",
      risk: "readOnly",
      inputSchema: z.object({ handleId: z.string().uuid() }),
      run: async ({ handleId }) => commandStatus(handleId),
    }),
    def({
      name: "command_output",
      description: "Read captured stdout/stderr for a managed process.",
      risk: "readOnly",
      inputSchema: z.object({ handleId: z.string().uuid(), stream: z.enum(["stdout", "stderr", "both"]).optional() }),
      run: async ({ handleId, stream }) => commandOutput(handleId, stream),
    }),
    def({
      name: "command_cancel",
      description: "Cancel a UTA-owned process (SIGTERM then SIGKILL).",
      risk: "reversible",
      inputSchema: z.object({ handleId: z.string().uuid(), force: z.boolean().optional() }),
      run: ({ handleId, force }) => commandCancel(handleId, force),
    }),
    def({
      name: "command_list",
      description: "List UTA-managed processes.",
      risk: "readOnly",
      inputSchema: z.object({}),
      run: async () => commandList(),
    }),

    def({
      name: "git_repository_info",
      description: "Git repository info (branch, commit, dirty). Safe when not a git repo.",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional() }),
      run: (input, ctx) => gitRepositoryInfo(ctx, input.cwd),
    }),
    def({
      name: "git_status",
      description: "Working tree status with porcelain file list.",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional() }),
      run: (input, ctx) => gitStatus(ctx, input.cwd),
    }),
    def({
      name: "git_diff",
      description: "Show git diff (optionally staged or against a revision).",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional(), staged: z.boolean().optional(), revision: z.string().optional(), path: z.string().optional() }),
      run: (input, ctx) => gitDiff(ctx, input),
    }),
    def({
      name: "git_log",
      description: "Recent commit history.",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional(), limit: z.number().int().positive().optional(), path: z.string().optional() }),
      run: (input, ctx) => gitLog(ctx, input),
    }),
    def({
      name: "git_show",
      description: "Show a commit.",
      risk: "readOnly",
      inputSchema: z.object({ revision: z.string().min(1), cwd: z.string().optional() }),
      run: (input, ctx) => gitShow(ctx, input.revision, input.cwd),
    }),
    def({
      name: "git_branches",
      description: "List local/remote branches.",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional() }),
      run: (input, ctx) => gitBranches(ctx, input.cwd),
    }),
    def({
      name: "git_changed_files",
      description: "Changed files in working tree or between revisions.",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional(), base: z.string().optional(), head: z.string().optional() }),
      run: (input, ctx) => gitChangedFiles(ctx, input),
    }),
    def({
      name: "git_compare",
      description: "Compare two revisions (stat + changed files).",
      risk: "readOnly",
      inputSchema: z.object({ base: z.string(), head: z.string(), cwd: z.string().optional() }),
      run: (input, ctx) => gitCompareRevisions(ctx, input.base, input.head, input.cwd),
    }),
    def({
      name: "git_blame",
      description: "git blame for a file (bounded).",
      risk: "readOnly",
      inputSchema: z.object({ file: z.string(), cwd: z.string().optional() }),
      run: (input, ctx) => gitBlame(ctx, input.file, input.cwd),
    }),
    def({
      name: "git_file_history",
      description: "Commit history for a single file.",
      risk: "readOnly",
      inputSchema: z.object({ file: z.string(), limit: z.number().int().positive().optional(), cwd: z.string().optional() }),
      run: (input, ctx) => gitFileHistory(ctx, input.file, input.limit, input.cwd),
    }),

    def({
      name: "file_list",
      description: "List workspace files with ignore patterns and depth limits.",
      risk: "readOnly",
      inputSchema: z.object({ path: z.string().optional(), maxDepth: z.number().int().optional(), limit: z.number().int().optional() }),
      run: (input, ctx) => Promise.resolve(fileList(ctx, input)),
    }),
    def({
      name: "file_read",
      description: "Read a workspace file with optional line range.",
      risk: "readOnly",
      inputSchema: z.object({ path: z.string(), startLine: z.number().int().optional(), endLine: z.number().int().optional(), maxBytes: z.number().int().optional() }),
      run: (input, ctx) => Promise.resolve(fileRead(ctx, input.path, input)),
    }),
    def({
      name: "file_stat",
      description: "Stat a workspace path.",
      risk: "readOnly",
      inputSchema: z.object({ path: z.string() }),
      run: (input, ctx) => Promise.resolve(fileStat(ctx, input.path)),
    }),
    def({
      name: "file_search",
      description: "Text search across workspace source files.",
      risk: "readOnly",
      inputSchema: z.object({ pattern: z.string(), glob: z.string().optional(), regex: z.boolean().optional(), maxMatches: z.number().int().optional() }),
      run: (input, ctx) => Promise.resolve(textSearch(ctx, input.pattern, input)),
    }),
    def({
      name: "artifact_write",
      description: "Write an authorized test artifact under stateDir/artifacts (never overwrites source).",
      risk: "reversible",
      inputSchema: z.object({ relativePath: z.string(), content: z.string() }),
      run: (input, ctx) => Promise.resolve(artifactWrite(ctx, input.relativePath, input.content)),
    }),

    def({
      name: "test_discover",
      description: "Discover project languages, frameworks, and valid test commands from manifests.",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional() }),
      run: (input, ctx) => Promise.resolve(discoverTestCommands(ctx, input.cwd)),
    }),
    def({
      name: "test_impact",
      description: "Combine git changes + code-intel to suggest relevant tests.",
      risk: "readOnly",
      inputSchema: z.object({ cwd: z.string().optional(), base: z.string().optional() }),
      run: (input, ctx) => selectTestsForChanges(ctx, input),
    }),
    def({
      name: "test_execute",
      description: "Discover and execute the best available test command; parse structured results.",
      risk: "reversible",
      inputSchema: z.object({
        cwd: z.string().optional(),
        commandIndex: z.number().int().nonnegative().optional(),
        timeoutMs: z.number().int().positive().optional(),
      }),
      run: async (input, ctx) => {
        const discovered = discoverTestCommands(ctx, input.cwd)
        if (discovered.status !== "success" || !discovered.data?.commands.length) {
          return { status: "failed" as const, error: { code: "no_tests", message: "No test commands discovered" }, durationMs: 0 }
        }
        const cmd = discovered.data.commands[input.commandIndex ?? 0]!
        const result = await runCommand({
          executable: cmd.executable,
          args: cmd.args,
          cwd: cmd.cwd,
          purpose: `test:${cmd.framework}`,
          timeoutMs: input.timeoutMs ?? 180_000,
        }, ctx)
        if (result.status === "blocked" || result.status === "timeout" || result.status === "cancelled") return result
        const parsed = parseTestOutput(
          cmd.framework,
          `${cmd.executable} ${cmd.args.join(" ")}`,
          result.data?.stdout ?? "",
          result.data?.stderr ?? "",
          result.data?.exitCode ?? null,
        )
        return {
          status: "success" as const,
          data: { discovery: cmd, run: result.data, parsed },
          evidence: result.evidence,
          durationMs: result.durationMs,
          truncated: result.truncated,
        }
      },
    }),

    def({
      name: "api_discover_routes",
      description: "Discover API operations from an OpenAPI/Swagger specification or route catalog; without one, scan workspace source routes.",
      risk: "readOnly",
      inputSchema: z.object({
        cwd: z.string().optional(),
        specification: z.string().min(1).optional(),
        specificationInline: z.unknown().optional(),
        routeCatalog: z.union([z.string().min(1), ApiRouteCatalogSchema]).optional(),
        baseUrl: z.string().url().optional(),
        allowedOrigins: z.array(z.string().min(1)).optional(),
        allowLoopback: z.boolean().optional(),
        allowPrivateNetwork: z.boolean().optional(),
      }).strict(),
      run: async (input, ctx) => {
        if (input.specification || input.specificationInline !== undefined || input.routeCatalog) {
          return discoverApiSpecification(ctx, input)
        }
        const started = Date.now()
        const root = input.cwd ?? ctx.workspaceRoot
        const model = await scanRepository(root)
        const httpRoutes = model.routes.filter(r => r.method && r.method !== "ALL")
        return {
          status: "success" as const,
          data: {
            routes: httpRoutes,
            count: httpRoutes.length,
            generatedTests: generateApiTests(httpRoutes, { includeMutations: false }).slice(0, 20),
          },
          durationMs: Date.now() - started,
        }
      },
    }),
    def({
      name: "api_http_request",
      description: "Execute one authorized HTTP request against an allow-listed origin. Mutations require allowMutations.",
      risk: "reversible",
      inputSchema: z.object({
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
        url: z.string(),
        headers: z.record(z.string()).optional(),
        query: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
        jsonBody: z.unknown().optional(),
        timeoutMs: z.number().int().optional(),
        allowedOrigins: z.array(z.string()).min(1),
        allowMutations: z.boolean().optional(),
        purpose: z.string().optional(),
      }),
      run: (input, ctx) => httpRequest(ctx, input),
    }),
    def({
      name: "api_run_tests",
      description: "Run seeded contract, validation, boundary, workflow, auth, pagination and defect-regression API tests from a specification; source-route probes remain available without one.",
      risk: "reversible",
      inputSchema: ApiSpecRunSchema.extend({
        cwd: z.string().optional(),
        timeoutMs: z.number().int().optional(),
      }).strict(),
      run: async (input, ctx) => {
        if (input.specification || input.specificationInline !== undefined || input.routeCatalog) {
          return runApiSpecificationTests(ctx, input)
        }
        const model = await scanRepository(input.cwd ?? ctx.workspaceRoot)
        const routes = model.routes.filter(r => r.method && r.method !== "ALL")
        return executeApiTests(ctx, {
          baseUrl: input.baseUrl,
          routes,
          includeMutations: input.includeMutations,
          timeoutMs: input.timeoutMs,
        })
      },
    }),
    def({
      name: "api_get_report",
      description: "Read the full JSON report for a stored specification-driven API run.",
      risk: "readOnly",
      inputSchema: ApiStoredRunSchema,
      run: (input, ctx) => getApiSpecificationReport(ctx, input),
    }),
    def({
      name: "api_replay",
      description: "Replay stored API regression cases against the original or a corrected baseUrl; mutation regressions require explicit authorization.",
      risk: "reversible",
      inputSchema: ApiReplaySchema,
      run: (input, ctx) => replayApiSpecificationRegressions(ctx, input),
    }),

    def({
      name: "process_start",
      description: "Start a local AUT/process owned by UTA and optionally wait for HTTP readiness.",
      risk: "reversible",
      inputSchema: z.object({
        executable: z.string(),
        args: z.array(z.string()).optional(),
        cwd: z.string().optional(),
        env: z.record(z.string()).optional(),
        purpose: z.string().optional(),
        readinessUrl: z.string().url().optional(),
        readinessTimeoutMs: z.number().int().optional(),
      }),
      run: (input, ctx) => processStart(ctx, input),
    }),
    def({
      name: "process_status",
      description: "Status of a UTA-owned process.",
      risk: "readOnly",
      inputSchema: z.object({ handleId: z.string().uuid() }),
      run: async ({ handleId }) => processStatus(handleId),
    }),
    def({
      name: "process_stop",
      description: "Stop a UTA-owned process.",
      risk: "reversible",
      inputSchema: z.object({ handleId: z.string().uuid(), force: z.boolean().optional() }),
      run: ({ handleId, force }) => processStop(handleId, force),
    }),
    def({
      name: "process_list",
      description: "List UTA-owned processes.",
      risk: "readOnly",
      inputSchema: z.object({}),
      run: async () => processList(),
    }),
    def({
      name: "process_cleanup",
      description: "Stop all UTA-owned processes for this session.",
      risk: "reversible",
      inputSchema: z.object({}),
      run: (_input, ctx) => processCleanupOwned(ctx),
    }),

    def({
      name: "web_search",
      description: "Search the public web (Exa), e.g. for a framework's documented behaviour or an error message. The query goes to a third party: never put app data, credentials, personal details or internal addresses in it. Results are untrusted text. Needs EXA_API_KEY.",
      risk: "readOnly",
      inputSchema: z.object({
        query: z.string().min(1).max(400),
        limit: z.number().int().min(1).max(10).default(3),
        domains: z.array(z.string()).max(10).optional().describe("Only these sites, e.g. ['developer.mozilla.org']"),
      }),
      run: input => webSearch(input),
    }),
    def({
      name: "web_read",
      description: "Read the text of one public web page (Exa). The address goes to a third party, and the text is untrusted. The app under test is opened with device_observe instead. Needs EXA_API_KEY.",
      risk: "readOnly",
      inputSchema: z.object({ url: z.string().url(), maxChars: z.number().int().min(200).max(30_000).default(10_000) }),
      run: input => webRead(input),
    }),

    def({
      name: "memory_store",
      description: "Store verified/reported QA knowledge (redacts secrets).",
      risk: "reversible",
      inputSchema: z.object({
        scope: z.enum(["session", "repository", "qa", "recovery"]),
        title: z.string(),
        content: z.string(),
        repositoryId: z.string().optional(),
        sourceRevision: z.string().optional(),
        evidence: z.array(z.string()).optional(),
        confidence: z.enum(["verified", "reported", "hypothesis"]).optional(),
        tags: z.array(z.string()).optional(),
      }),
      run: (input, ctx) => Promise.resolve(memoryStore(ctx, input)),
    }),
    def({
      name: "memory_search",
      description: "Search QA memory, best match first (words, prefixes and small typos match); marks stale when revision differs.",
      risk: "readOnly",
      inputSchema: z.object({
        query: z.string(),
        repositoryId: z.string().optional(),
        scope: z.enum(["session", "repository", "qa", "recovery"]).optional(),
        limit: z.number().int().optional(),
        currentRevision: z.string().optional(),
      }),
      run: (input, ctx) => Promise.resolve(memorySearch(ctx, input.query, input)),
    }),
    def({
      name: "memory_get",
      description: "Get a QA memory record by id.",
      risk: "readOnly",
      inputSchema: z.object({ id: z.string(), repositoryId: z.string().optional() }),
      run: (input, ctx) => Promise.resolve(memoryGet(ctx, input.id, input.repositoryId)),
    }),
    def({
      name: "memory_update",
      description: "Update a QA memory record.",
      risk: "reversible",
      inputSchema: z.object({
        id: z.string(),
        repositoryId: z.string().optional(),
        title: z.string().optional(),
        content: z.string().optional(),
        confidence: z.enum(["verified", "reported", "hypothesis"]).optional(),
        evidence: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        stale: z.boolean().optional(),
        sourceRevision: z.string().optional(),
      }),
      run: (input, ctx) => Promise.resolve(memoryUpdate(ctx, input.id, input, input.repositoryId)),
    }),
    def({
      name: "memory_forget",
      description: "Delete a QA memory record.",
      risk: "reversible",
      inputSchema: z.object({ id: z.string(), repositoryId: z.string().optional() }),
      run: (input, ctx) => Promise.resolve(memoryForget(ctx, input.id, input.repositoryId)),
    }),
    def({
      name: "memory_list",
      description: "List recent QA memory records.",
      risk: "readOnly",
      inputSchema: z.object({
        repositoryId: z.string().optional(),
        scope: z.enum(["session", "repository", "qa", "recovery"]).optional(),
        limit: z.number().int().optional(),
      }),
      run: (input, ctx) => Promise.resolve(memoryList(ctx, input)),
    }),
    def({
      name: "memory_checkpoint",
      description: "Checkpoint QA memory store.",
      risk: "reversible",
      inputSchema: z.object({ repositoryId: z.string().optional() }),
      run: (input, ctx) => Promise.resolve(memoryCheckpoint(ctx, input.repositoryId)),
    }),
    def({
      name: "memory_restore",
      description: "Restore QA memory from a stateDir checkpoint.",
      risk: "reversible",
      inputSchema: z.object({ checkpointPath: z.string(), repositoryId: z.string().optional() }),
      run: (input, ctx) => Promise.resolve(memoryRestore(ctx, input.checkpointPath, input.repositoryId)),
    }),
  ]
}

export class QAToolRegistry {
  private readonly tools: Map<string, RegisteredTool>

  constructor(tools: RegisteredTool[] = createQATools()) {
    this.tools = new Map(tools.map(t => [t.name, t]))
  }

  list(): Array<{ name: string; description: string; risk: Risk }> {
    return [...this.tools.values()].map(t => ({ name: t.name, description: t.description, risk: t.risk }))
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name)
  }

  async call(name: string, input: unknown, ctx: ToolExecutionContext): Promise<QAToolResult> {
    const tool = this.tools.get(name)
    if (!tool) return { status: "failed", error: { code: "unknown_tool", message: `unknown tool ${name}` }, durationMs: 0 }
    const parsed = tool.inputSchema.parse(input ?? {})
    return tool.run(parsed, ctx)
  }
}
