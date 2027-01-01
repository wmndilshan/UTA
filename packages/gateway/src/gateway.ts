import { join } from "node:path"
import { z } from "zod"
import {
  Action,
  ActionSpec,
  AppTarget,
  appIdOf,
  classifyRisk,
  evaluateAssertion,
  findNode,
  readOnlyDecision,
  emptySignals,
  type Signals,
  findAncestors,
  isCanvasScreen,
  isSensitiveField,
  labelOf,
  renderTree,
  TestCase,
  type ArtifactStore,
  type Bounds,
  type DeviceDriver,
  type HumanChannel,
  type Observation,
  type Risk,
  type RunMode,
  type RunReport,
  type TestStep,
  type UiNode,
} from "@uta/core"
import { analyzeImpact, changedFiles, scanRepository } from "@uta/code-intel"
import { classifyFailure, exploreApp, investigateDefect, resolveSpec, runAutonomousApiSession, runAutonomousTestingSession, runCase, runFailureInvestigation, SkillStore, summarize, uniqueQuery, withReadOnlyGuard } from "@uta/control-plane"
import { tiersFromEnv } from "@uta/llm"
import { FileArtifactStore, listRuns, newRunDir, writeRunReport } from "@uta/reporting"
import { buildKnowledgeModel, compileCase, draftCases, FileCaseStore, generateFormCases, generateSmokeSuite, generateStatefulSuite } from "@uta/testgen"
import { ApiSpecRunSchema, createQATools, type ToolExecutionContext } from "@uta/tools"
import { findPlaybooks, loadPlaybooks } from "./playbooks"

export interface GatewayTool<I extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string
  description: string
  inputSchema: I
  risk: Risk
  run(input: z.infer<I>): Promise<unknown>
}

export interface GatewayDeps {
  createDriver(target: AppTarget, artifacts: ArtifactStore): DeviceDriver
  casesDir: string
  runsDir: string
  stateDir: string
  human?: HumanChannel
  /** Authorized workspace root for command/git/file tools (defaults to cwd). */
  workspaceRoot?: string
  allowInteractiveApproval?: boolean
}

interface DeviceSession {
  key: string
  platform: AppTarget["platform"]
  appId: string
  driver: DeviceDriver
  artifacts: FileArtifactStore
  last?: Observation
  readOnly?: boolean
  /** Numbered boxes are drawn after every observation once the caller asked for them. */
  grounded?: boolean
  /** Mark number → element id, valid for `last` only. */
  marks: Map<number, string>
  /** What was done in this session, ready to be saved as a test case. */
  steps: TestStep[]
}

/** Actions that can open another screen. */
const MOVES = new Set<Action["type"]>(["tap", "back", "goForward", "navigate", "openDeepLink"])

const tool = <I extends z.ZodTypeAny>(definition: GatewayTool<I>): GatewayTool => definition as unknown as GatewayTool

/**
 * Transport-free tool catalogue (≈ iOS AgentGateway). The CLI `tool` command and the
 * MCP server both expose exactly this list, so what callers see is what is enforced.
 */
export class Gateway {
  private session?: DeviceSession
  readonly tools: GatewayTool[]

  constructor(private readonly deps: GatewayDeps) {
    const cases = new FileCaseStore(deps.casesDir)
    const skills = new SkillStore(join(deps.stateDir, "skills.json"))
    const toolCtx = (): ToolExecutionContext => ({
      workspaceRoot: this.deps.workspaceRoot ?? process.cwd(),
      stateDir: this.deps.stateDir,
      runsDir: this.deps.runsDir,
      human: this.deps.human,
      allowInteractiveApproval: this.deps.allowInteractiveApproval ?? Boolean(this.deps.human),
    })
    const qaTools = createQATools().map(qa => tool({
      name: qa.name,
      description: qa.description,
      inputSchema: qa.inputSchema,
      risk: qa.risk,
      run: async (input) => qa.run(input, toolCtx()),
    }))

    this.tools = [
      tool({
        name: "device_observe",
        description: "Start (or reuse) a session on the target app and return the current screen as an element list. With grounded=true it also returns a screenshot with numbered boxes; pass a number to device_act as `mark`. restart=true begins at the app's start screen, which a recorded case needs to replay.",
        inputSchema: z.object({ target: AppTarget, readOnly: z.boolean().optional(), grounded: z.boolean().optional(), restart: z.boolean().optional() }),
        risk: "readOnly",
        run: async ({ target, readOnly, grounded, restart }) => {
          if (restart) await this.close()
          const session = await this.sessionFor(target, readOnly, restart)
          session.grounded = grounded ?? session.grounded
          return this.look(session)
        },
      }),
      tool({
        name: "device_act",
        description: "Perform one action on the current session. Name the element either by \`mark\` (a number from the latest grounded screenshot: taps it, or types \`text\` into it) or by an \`action\` with an element query ({testId|role|name|text}). Runtime risk is classified per action: launchApp{reset}, clearStorage, and destructive labels are refused here — put them in a reviewed test case instead.",
        inputSchema: z.object({ action: ActionSpec.optional(), mark: z.number().int().min(1).optional(), text: z.string().optional() }),
        // Catalogue hint: most acts are reversible; run() refuses actions classifyRisk marks destructive.
        risk: "reversible",
        run: async ({ action, mark, text }) => {
          const session = this.session
          if (!session?.last) throw new Error("call device_observe first")
          if (Boolean(action) === Boolean(mark)) throw new Error("pass exactly one of action or mark")
          const resolved = mark ? resolveMark(session, mark, text) : resolveSpec(action!, session.last)
          if (!resolved.ok) return { ok: false, error: resolved.detail }
          if (resolved.action.type === "typeText" && isSensitiveField(resolved.element)) {
            return {
              ok: false,
              humanRequired: true,
              error: "Sensitive fields (password, OTP, PIN, CVV, security code) must be entered by a person in the visible browser; use the CLI interactive run or human_takeover.",
            }
          }
          const ancestors = resolved.element ? findAncestors(session.last.root, resolved.element.id) : []
          const dialogContainer = ancestors.slice().reverse().find(node => ["dialog", "alert", "alertdialog"].includes(node.role)) ?? ancestors[ancestors.length - 1]
          const risk = classifyRisk(resolved.action, resolved.element, undefined, {
            container: dialogContainer,
            dialogTitle: dialogContainer?.name,
            screenLocation: session.last.app.location,
          })
          if (session.readOnly) {
            // The caller's own readOnly label on a script proves nothing.
            if (resolved.action.type === "evaluateScript") return { ok: false, risk, error: "read-only session refused evaluateScript: nothing proves what a script does" }
            const allowed = readOnlyDecision(resolved.action, resolved.element, session.last)
            if (!allowed.allow) {
              return { ok: false, risk, error: `read-only session refused ${resolved.action.type}: ${allowed.reason}` }
            }
          }
          if (risk === "destructive") {
            const label = summarize(resolved.action, session.last)
            const hint = resolved.action.type === "launchApp" && resolved.action.reset
              ? "launchApp with reset clears app data (pm clear)"
              : resolved.action.type === "clearStorage"
                ? "clearStorage wipes site data"
                : "destructive UI / policy label"
            return {
              ok: false,
              risk,
              error: `refused: ${label} is destructive (${hint}); put it in a reviewed test case with allowDestructive / human approval instead`,
            }
          }
          // Described before acting: element ids mean nothing on the screen that follows.
          const summary = summarize(resolved.action, session.last).replace(/\s+/g, " ")
          const recorded = ActionSpec.parse({ ...resolved.action, ...(resolved.element ? { target: uniqueQuery(session.last.root, resolved.element) } : {}), ...("to" in resolved.action && action && "to" in action ? { to: action.to } : {}) })
          const before = session.last
          const result = await session.driver.perform(resolved.action)
          if (result.ok) session.steps.push({ action: summary, do: recorded })
          const screen = await this.look(session)
          // Navigation that led somewhere joins the learned map, which later runs use to find their way.
          if (result.ok && MOVES.has(resolved.action.type) && session.last.signature !== before.signature && !isCanvasScreen(before.root) && readOnlyDecision(resolved.action, resolved.element, before).allow) {
            skills.remember(session.appId, summary, before.root, recorded, undefined, session.last.root)
          }
          return { ...result, risk, action: summary, ...screen }
        },
      }),
      tool({
        name: "device_check",
        description: "Check that text is on the current screen. A check that holds is recorded as the expectation of the last step, so record_case writes a test that verifies something.",
        inputSchema: z.object({ text: z.string().min(1) }),
        risk: "readOnly",
        run: async ({ text }) => {
          const session = this.session
          if (!session?.last) throw new Error("call device_observe first")
          const expectation = { kind: "textContains" as const, text }
          const verdict = evaluateAssertion(expectation, session.last)
          if (verdict.status === "pass") {
            const step = session.steps.at(-1)
            if (step) step.expect = [...(step.expect ?? []), expectation]
            else session.steps.push({ action: `Wait for "${text}"`, do: { type: "waitFor", text }, expect: [expectation] })
          }
          return { status: verdict.status, detail: verdict.detail, location: session.last.app.location, recordedSteps: session.steps.length }
        },
      }),
      tool({
        name: "record_case",
        description: "Save the actions and checks of the current session as a test case that run_case can replay. Refuses a recording without any check, because it could never fail for the right reason.",
        inputSchema: z.object({ key: TestCase.shape.key, title: z.string().min(1), overwrite: z.boolean().default(false) }),
        risk: "reversible",
        run: async ({ key, title, overwrite }) => {
          const session = this.session
          if (!session?.steps.length) throw new Error("nothing recorded yet: use device_act and device_check first")
          if (!session.steps.some(step => step.expect?.length)) throw new Error("add at least one device_check before saving")
          if (!overwrite && cases.list().some(entry => entry.key === key)) throw new Error(`case ${key} already exists; pass overwrite=true to replace it`)
          const file = cases.write({ key, title, platforms: [session.platform], tags: ["recorded"], setup: { launch: true, restart: true }, steps: session.steps, invariants: [{ kind: "noCrash" }], source: "recorded" })
          return { key, file, steps: session.steps.length }
        },
      }),
      tool({
        name: "app_route",
        description: "How to get from the current screen to one with a control or heading named `to`, from steps that worked in earlier runs. Perform them with device_act; a screen may have changed since.",
        inputSchema: z.object({ to: z.string().min(1) }),
        risk: "readOnly",
        run: async ({ to }) => {
          const session = this.session
          if (!session?.last) throw new Error("call device_observe first")
          const route = skills.routeToLabel(session.appId, to, session.last.root)
          return route ? { known: true, steps: route.map(skill => ({ step: skill.step, actions: skill.actions, lastWorked: skill.updatedAt })) } : { known: false }
        },
      }),
      tool({
        name: "skill_find",
        description: "Find testing playbooks for a task (forms, lists, search, sign-in, phones, failures, and the project's own in <state dir>/skills). Read the best one with skill_read before testing.",
        inputSchema: z.object({ query: z.string().min(1) }),
        risk: "readOnly",
        run: async ({ query }) => findPlaybooks(loadPlaybooks(join(deps.stateDir, "skills")), query),
      }),
      tool({
        name: "skill_read",
        description: "Read one testing playbook. `related` names the playbooks it leads to.",
        inputSchema: z.object({ name: z.string().min(1) }),
        risk: "readOnly",
        run: async ({ name }) => {
          const playbooks = loadPlaybooks(join(deps.stateDir, "skills"))
          const playbook = playbooks.find(candidate => candidate.name === name)
          if (!playbook) throw new Error(`no playbook ${name}; there are: ${playbooks.map(candidate => candidate.name).join(", ")}`)
          return playbook
        },
      }),
      tool({
        name: "device_stop",
        description: "End the current device session and return its artifacts.",
        inputSchema: z.object({}),
        risk: "readOnly",
        run: async () => this.close(),
      }),
      tool({
        name: "list_cases",
        description: "List stored test cases.",
        inputSchema: z.object({}),
        risk: "readOnly",
        run: async () => cases.list(),
      }),
      tool({
        name: "read_case",
        description: "Read one test case by key.",
        inputSchema: z.object({ key: z.string() }),
        risk: "readOnly",
        run: async ({ key }) => cases.read(key),
      }),
      tool({
        name: "write_case",
        description: "Create or replace a test case (YAML file keyed by case key).",
        inputSchema: z.object({ testCase: TestCase }),
        risk: "reversible",
        run: async ({ testCase }) => ({ file: cases.write(testCase) }),
      }),
      tool({
        name: "run_case",
        description: "Run a stored test case end to end and return the report. Unattended: destructive steps are blocked unless allowDestructive.",
        inputSchema: z.object({ key: z.string(), target: AppTarget, mode: z.enum(["auto", "review-destructive", "step-by-step"]).default("auto"), allowDestructive: z.boolean().default(false), readOnly: z.boolean().default(false) }),
        risk: "reversible",
        run: async ({ key, target, mode, allowDestructive, readOnly }) => {
          await this.close()
          return summarizeReport(await this.runOne(cases.read(key), target, mode, allowDestructive, skills, readOnly))
        },
      }),
      tool({
        name: "run_smoke",
        description: "Generate the deterministic smoke suite (from source when repo is given) and run it.",
        inputSchema: z.object({ target: AppTarget, repo: z.string().optional(), maxRoutes: z.number().int().default(15) }),
        risk: "reversible",
        run: async ({ target, repo, maxRoutes }) => {
          await this.close()
          const model = repo ? await scanRepository(repo) : undefined
          const suite = generateSmokeSuite(model, { platform: target.platform, maxRoutes })
          const reports: RunReport[] = []
          for (const testCase of suite) reports.push(await this.runOne(testCase, target, "auto", false, skills, false))
          return reports.map(summarizeReport)
        },
      }),
      tool({
        name: "explore",
        description: "Crawl safe entry points from the launch screen (no toggles, no destructive or submitting buttons) and report screens and issues; optionally save the visited screens as smoke cases.",
        inputSchema: z.object({ target: AppTarget, maxActions: z.number().int().max(30).default(8), save: z.boolean().default(false) }),
        risk: "reversible",
        run: async ({ target, maxActions, save }) => {
          await this.close()
          const { dir } = newRunDir(deps.runsDir, "explore")
          const driver = deps.createDriver(target, new FileArtifactStore(dir))
          await driver.start()
          try {
            const report = await exploreApp(driver, { maxActions })
            const saved = save ? report.cases.map(testCase => cases.write(testCase)) : []
            return { ...report, saved }
          } finally {
            await driver.stop()
          }
        },
      }),
      tool({
        name: "autonomous_test",
        description: "For platform api, supply baseUrl and specification to run bounded contract tests. For UI targets, autonomous testing: observes target, discovers features, derives business workflows (CRUD, search, sort, negative), executes prioritized tests, discovers defects, minimizes reproduction steps, and produces a comprehensive QA report. Pass objective for goal-directed runs (e.g. inspect first 20 records).",
        inputSchema: z.object({
          target: z.union([AppTarget, ApiSpecRunSchema.pick({ baseUrl: true, environment: true }).extend({
            platform: z.literal("api"),
            specification: z.string().min(1),
          })]),
          objective: z.string().optional(),
          workspace: z.string().optional(),
          maxActions: z.number().int().default(50),
          maxTestCases: z.number().int().default(10),
          maxRuntimeMs: z.number().int().default(120_000),
          allowDestructive: z.boolean().default(false),
          disposableEnv: z.boolean().default(true),
          includeApiMutations: z.boolean().optional(),
        }),
        risk: "reversible",
        run: async ({ target, objective, workspace, maxActions, maxTestCases, maxRuntimeMs, allowDestructive, disposableEnv, includeApiMutations }) => {
          if (target.platform === "api") {
            const { platform, ...contract } = target
            return runAutonomousApiSession(toolCtx(), {
              ...contract, objective, includeMutations: includeApiMutations,
              budgets: { maxRequests: maxActions, maxTestCases, maxDurationMs: maxRuntimeMs },
            })
          }
          await this.close()
          const { dir } = newRunDir(deps.runsDir, "autonomous-test")
          const driver = deps.createDriver(target, new FileArtifactStore(dir))
          await driver.start()
          try {
            return await runAutonomousTestingSession({
              driver,
              appId: appIdOf(target),
              target,
              objective,
              allowDestructive,
              disposableEnv,
              human: deps.human,
              tiers: tiersFromEnv(),
              skills,
              artifactDir: join(dir, "session"),
              workspaceRoot: workspace ?? this.deps.workspaceRoot,
              apiBaseUrl: "baseUrl" in target ? target.baseUrl : undefined,
              includeApiMutations,
              budgets: {
                maxActions,
                maxTestCases,
                maxRuntimeMs,
              },
            })
          } finally {
            await driver.stop()
          }
        },
      }),
      tool({
        name: "investigate_failures",
        description: "investigate failing tests and optionally run authorized API functional tests — discover tests/routes, execute, classify failures, correlate git/source/UI-API, reproduce, synthesize regressions, update QA memory.",
        inputSchema: z.object({
          workspace: z.string().optional(),
          objective: z.string().min(1),
          baselineRevision: z.string().optional(),
          compareBaseline: z.boolean().optional(),
          executeTests: z.boolean().optional(),
          baseUrl: z.string().url().optional(),
          includeApiMutations: z.boolean().optional(),
        }),
        risk: "reversible",
        run: async ({ workspace, objective, baselineRevision, compareBaseline, executeTests, baseUrl, includeApiMutations }) => {
          const root = workspace ?? this.deps.workspaceRoot ?? process.cwd()
          const { dir } = newRunDir(deps.runsDir, "investigate")
          return runFailureInvestigation({
            workspaceRoot: root,
            stateDir: join(dir, "investigation"),
            repositoryId: root,
            objective,
            baselineRevision,
            compareBaseline: compareBaseline ?? Boolean(baselineRevision),
            executeTests: executeTests ?? true,
            baseUrl,
            includeApiMutations,
            human: deps.human,
            allowInteractiveApproval: deps.allowInteractiveApproval ?? Boolean(deps.human),
          })
        },
      }),
      tool({
        name: "analyze_repo",
        description: "Scan a source repository with tree-sitter and summarise screens, routes, test ids and forms.",
        inputSchema: z.object({ repo: z.string() }),
        risk: "readOnly",
        run: async ({ repo }) => {
          const model = await scanRepository(repo)
          return { platforms: model.platforms, android: model.android, routes: model.routes, screens: model.screens, forms: model.forms, elements: model.elements.length, skipped: model.skipped.length }
        },
      }),
      tool({
        name: "plan_tests",
        description: "Impact analysis for the working-tree diff: changed files → affected screens/routes, risk level, and suggested smoke routes.",
        inputSchema: z.object({ repo: z.string(), base: z.string().default("HEAD") }),
        risk: "readOnly",
        run: async ({ repo, base }) => {
          const model = await scanRepository(repo)
          return analyzeImpact(model, await changedFiles(repo, base))
        },
      }),
      tool({
        name: "generate_cases",
        description: "Generate draft test cases: deterministic smoke + form cases from source, plus model-drafted cases from a user story when a model is configured. Drafts are returned, not saved.",
        inputSchema: z.object({ repo: z.string().optional(), platform: z.enum(["web", "android", "ios"]), story: z.string().optional() }),
        risk: "readOnly",
        run: async ({ repo, platform, story }) => {
          const model = repo ? await scanRepository(repo) : undefined
          const drafts = [...generateSmokeSuite(model, { platform }), ...(model ? generateFormCases(model, platform) : [])]
          const tiers = tiersFromEnv()
          if (story && tiers) drafts.push(...await draftCases(tiers.strong, { platform, story, model }))
          return drafts
        },
      }),
      tool({
        name: "list_runs",
        description: "List recent runs with their status.",
        inputSchema: z.object({ limit: z.number().int().default(20) }),
        risk: "readOnly",
        run: async ({ limit }) => listRuns(deps.runsDir).slice(0, limit).map(run => ({ runId: run.runId, status: run.report?.status, case: run.report?.caseKey, summary: run.report?.summary })),
      }),
      tool({
        name: "get_report",
        description: "Full JSON report of one run.",
        inputSchema: z.object({ runId: z.string() }),
        risk: "readOnly",
        run: async ({ runId }) => listRuns(deps.runsDir).find(run => run.runId === runId)?.report ?? { error: `no run ${runId}` },
      }),
      tool({
        name: "investigate_defect",
        description: "Diagnose, isolate, reproduce and generate regression tests for a failed test run.",
        inputSchema: z.object({
          runId: z.string().describe("Run ID to investigate"),
          target: AppTarget.optional().describe("Optional app target to execute active reproduction loop"),
          maxAttempts: z.number().int().default(2).describe("Maximum reproduction attempts"),
          allowDestructive: z.boolean().default(false).describe("Explicit authorization required to replay destructive steps"),
        }),
        risk: "reversible",
        run: async ({ runId, target, maxAttempts, allowDestructive }) => {
          const run = listRuns(deps.runsDir).find(r => r.runId === runId)
          if (!run?.report) throw new Error(`Run ${runId} not found or has no report`)
          const failedStepIdx = run.report.steps.findIndex(s => s.status === "failed" || s.status === "environment_error")
          const failedStep = failedStepIdx >= 0 ? run.report.steps[failedStepIdx] : undefined
          const signals = emptySignals()
          const category = failedStep
            ? classifyFailure(failedStep.error, signals, failedStep, failedStep.result)
            : "unknown"

          if (!target || failedStepIdx < 0 || !failedStep) {
            return {
              runId,
              caseKey: run.report.caseKey,
              status: run.report.status,
              classification: category,
              reproduction: null,
              note: "Provide target and ensure run contains a failed step to execute active reproduction loop",
            }
          }
          await this.close()
          const originalCase = cases.read(run.report.caseKey)
          const { dir } = newRunDir(deps.runsDir, `repro-${run.report.caseKey}`)
          const artifacts = new FileArtifactStore(dir)
          const driver = deps.createDriver(target, artifacts)
          await driver.start()
          try {
            return await investigateDefect({
              driver,
              appId: run.report.appId,
              originalCase,
              failedStepIndex: failedStepIdx,
              failedStep,
              signals,
              maxReproductionAttempts: maxAttempts,
              allowDestructive,
            })
          } finally {
            await driver.stop()
          }
        },
      }),
      tool({
        name: "build_knowledge_model",
        description: "Build an ApplicationKnowledgeModel synthesizing static code intelligence and user requirements.",
        inputSchema: z.object({
          repo: z.string().optional().describe("Path to repository to scan"),
          platform: z.enum(["web", "android", "ios"]).default("web"),
          requirements: z.array(z.string()).default([]).describe("User stories or acceptance criteria"),
        }),
        risk: "readOnly",
        run: async ({ repo, platform, requirements }) => {
          const appModel = repo ? await scanRepository(repo) : undefined
          return buildKnowledgeModel({ platform, appModel, requirements })
        },
      }),
      tool({
        name: "generate_stateful_suite",
        description: "Synthesize stateful multi-screen test cases (including auth boundary and form validation tests) from the application knowledge model.",
        inputSchema: z.object({
          repo: z.string().optional().describe("Path to repository to scan"),
          platform: z.enum(["web", "android", "ios"]).default("web"),
          requirements: z.array(z.string()).default([]).describe("User stories or acceptance criteria"),
          save: z.boolean().default(false).describe("Save generated test cases to casesDir"),
        }),
        risk: "reversible",
        run: async ({ repo, platform, requirements, save }) => {
          const appModel = repo ? await scanRepository(repo) : undefined
          const knowledge = buildKnowledgeModel({ platform, appModel, requirements })
          const suite = generateStatefulSuite(knowledge)
          const saved = save ? suite.map(tc => cases.write(tc)) : []
          return {
            suiteCount: suite.length,
            cases: suite,
            saved,
          }
        },
      }),
      tool({
        name: "list_targets",
        description: "List available device targets or platform environments (web browsers, connected adb devices, iOS simulators).",
        inputSchema: z.object({
          platform: z.enum(["web", "android", "ios"]).optional().describe("Platform to filter by"),
        }),
        risk: "readOnly",
        run: async ({ platform }) => {
          const targets: { platform: string; target: string; status: string }[] = []
          if (!platform || platform === "web") {
            targets.push({ platform: "web", target: "chromium", status: "ready" })
            targets.push({ platform: "web", target: "firefox", status: "ready" })
            targets.push({ platform: "web", target: "webkit", status: "ready" })
          }
          if (!platform || platform === "android") {
            try {
              const { execFile } = await import("node:child_process")
              const { promisify } = await import("node:util")
              const execFileAsync = promisify(execFile)
              const { stdout } = await execFileAsync("adb", ["devices"]).catch(() => ({ stdout: "" }))
              const lines = stdout.split("\n").slice(1).filter(l => l.includes("\tdevice"))
              for (const line of lines) {
                const [serial] = line.split("\t")
                if (serial) targets.push({ platform: "android", target: serial.trim(), status: "connected" })
              }
            } catch {}
          }
          if (!platform || platform === "ios") {
            try {
              const { execFile } = await import("node:child_process")
              const { promisify } = await import("node:util")
              const execFileAsync = promisify(execFile)
              const { stdout } = await execFileAsync("idb", ["list-targets", "--json"]).catch(() => ({ stdout: "" }))
              if (stdout) {
                const parsed = JSON.parse(stdout)
                for (const t of parsed) {
                  targets.push({ platform: "ios", target: t.name || t.udid, status: t.state || "unknown" })
                }
              }
            } catch {}
          }
          return targets
        },
      }),
      tool({
        name: "extract_data",
        description: "Extract structured data from the current web page with CSS selectors in one call. Prefer this over dumping the full accessibility tree. Web sessions only.",
        inputSchema: z.object({
          itemSelector: z.string().optional().describe("CSS selector of repeated items, e.g. '.card' or '[data-testid=record-card]'."),
          fields: z.record(z.union([
            z.string(),
            z.object({
              selector: z.string().optional(),
              attr: z.string().optional(),
              all: z.boolean().optional(),
            }),
          ])).optional().describe("Map of output key -> selector or {selector, attr, all}."),
          rootSelector: z.string().optional(),
          inDialog: z.boolean().optional().default(false),
          limit: z.number().int().min(1).max(200).optional().default(50),
        }),
        risk: "readOnly",
        run: async (input) => {
          const session = this.session
          if (!session) return { ok: false, error: "call device_observe first" }
          if (!("extractData" in session.driver) || typeof (session.driver as { extractData?: unknown }).extractData !== "function") {
            return { ok: false, error: "extract_data is only available on web sessions" }
          }
          return (session.driver as { extractData: (req: unknown) => Promise<unknown> }).extractData(input)
        },
      }),
      tool({
        name: "detect_captcha",
        description: "Detect whether an active browser session has encountered a CAPTCHA or bot verification challenge.",
        inputSchema: z.object({
          target: AppTarget.optional().describe("Optional target to inspect; if omitted, checks the active session"),
        }),
        risk: "readOnly",
        run: async ({ target }) => {
          let session = this.session
          if (target) {
            session = await this.sessionFor(target)
          }
          if (!session) {
            return { detected: false, message: "No active session to inspect" }
          }
          if ("detectCaptcha" in session.driver && typeof (session.driver as any).detectCaptcha === "function") {
            const res = await (session.driver as any).detectCaptcha()
            return {
              detected: res.detected,
              reason: res.reason,
              blocker: session.last?.app.blocker,
            }
          }
          const hasBlocker = Boolean(session.last?.app.blocker?.includes("captcha"))
          return {
            detected: hasBlocker,
            reason: session.last?.app.blocker,
          }
        },
      }),
      tool({
        name: "human_takeover",
        description: "Pause automation while a person completes a CAPTCHA or enters a sensitive value in the visible browser. Call with completed=false to present instructions, then call again with completed=true after the person finishes. Never send the secret value to UTA.",
        inputSchema: z.object({
          instructions: z.string().min(1),
          completed: z.boolean().default(false),
          note: z.string().optional(),
        }),
        risk: "reversible",
        run: async ({ instructions, completed, note }) => {
          if (!this.session) return { ok: false, status: "no_session", error: "Start a browser session first." }
          if (!completed) {
            const screenshot = await this.session.driver.screenshot().catch(() => undefined)
            const artifact = screenshot ? await this.session.artifacts.put("human-takeover.png", screenshot, "screenshot") : undefined
            return { ok: true, status: "waiting_for_human", instructions, screenshot: artifact?.path, warning: "Complete the action only in the visible browser; do not provide passwords or codes in chat." }
          }
          this.session.last = await this.session.driver.observe({ screenshot: true })
          return {
            ok: !this.session.last.app.blocker,
            status: this.session.last.app.blocker ? "still_blocked" : "resumed",
            note,
            blocker: this.session.last.app.blocker,
            screenshot: this.session.last.screenshot?.path,
            location: this.session.last.app.location,
          }
        },
      }),
      ...qaTools,
    ]
  }

  async call(name: string, input: unknown): Promise<unknown> {
    const found = this.tools.find(candidate => candidate.name === name)
    if (!found) throw new Error(`unknown tool ${name}`)
    return found.run(found.inputSchema.parse(input ?? {}))
  }

  async close(): Promise<unknown> {
    const session = this.session
    this.session = undefined
    return session ? session.driver.stop() : []
  }

  /** Observes, and draws marks when the session is grounded. */
  private async look(session: DeviceSession) {
    session.last = await session.driver.observe({ screenshot: !session.grounded })
    session.marks.clear()
    let grounding: { image?: string; marks: { mark: number; elementId: string; role: string; label: string; bounds?: Bounds }[] } | undefined
    let groundingError: string | undefined
    if (session.grounded && session.driver.groundedScreenshot) {
      try {
        const shot = await session.driver.groundedScreenshot()
        for (const { mark, elementId } of shot.marks) session.marks.set(mark, elementId)
        grounding = {
          image: session.artifacts.pathFor(`grounding-${shot.snapshotId}.png`),
          marks: shot.marks.map(({ mark, elementId }) => {
            const node = findNode(session.last!.root, elementId)
            return { mark, elementId, role: node?.role ?? "", label: node ? labelOf(node) : "", bounds: node?.bounds }
          }),
        }
      } catch (error) {
        groundingError = String(error instanceof Error ? error.message : error)
      }
    } else if (session.grounded) {
      groundingError = `${session.platform} has no visual grounding; use element queries`
    }
    return {
      snapshotId: session.last.snapshotId,
      location: session.last.app.location,
      foreground: session.last.app.foreground,
      screenshot: session.last.screenshot?.path ?? grounding?.image,
      ...(grounding ? { grounding } : {}),
      ...(groundingError ? { groundingError } : {}),
      elements: renderTree(session.last.root),
      signals: briefSignals(session.last.signals),
      recordedSteps: session.steps.length,
    }
  }

  private async sessionFor(target: AppTarget, readOnly = false, restart = false): Promise<DeviceSession> {
    const key = JSON.stringify({ target, readOnly })
    if (this.session?.key === key) return this.session
    await this.close()
    const { dir } = newRunDir(this.deps.runsDir, "session")
    const artifacts = new FileArtifactStore(dir)
    const created = this.deps.createDriver(target, artifacts)
    const driver = readOnly ? withReadOnlyGuard(created) : created
    await driver.start()
    if (restart && target.platform !== "web") await driver.perform({ type: "terminateApp" })
    await driver.perform({ type: "launchApp", reset: false })
    this.session = { key, platform: target.platform, appId: appIdOf(target), driver, artifacts, readOnly, marks: new Map(), steps: [] }
    return this.session
  }

  private async runOne(testCase: TestCase, target: AppTarget, mode: RunMode, allowDestructive: boolean, skills: SkillStore, readOnly = false): Promise<RunReport> {
    const { runId, dir } = newRunDir(this.deps.runsDir, testCase.key)
    const artifacts = new FileArtifactStore(dir)
    const report = await runCase({
      ir: compileCase(testCase),
      driver: this.deps.createDriver(target, artifacts),
      appId: appIdOf(target),
      runId,
      mode,
      allowDestructive,
      readOnly,
      human: this.deps.human,
      tiers: tiersFromEnv(),
      skills,
      checkpointPath: join(this.deps.stateDir, "checkpoints.sqlite"),
    })
    report.artifacts.push(...artifacts.saved)
    writeRunReport(report, dir)
    return report
  }
}

/** Problems in full, requests as one line each: bodies are mostly page source and can hold personal data. */
function briefSignals({ networkActivity, webSocketEvents: _, ...problems }: Signals) {
  const requests = networkActivity
    .filter(event => event.error || (event.status ?? 0) >= 400 || !/\/_next\/|[?&]_rsc=|\.(js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf)(\?|$)/i.test(event.url))
    .slice(-20)
    .map(event => `${event.method} ${event.url.slice(0, 200)} ${event.error ?? event.status ?? "pending"}`)
  return { ...Object.fromEntries(Object.entries(problems).filter(([, list]) => list.length)), ...(requests.length ? { requests } : {}) }
}

/** A mark is only meaningful on the screenshot it was drawn on, which is always the latest one. */
function resolveMark(session: DeviceSession, mark: number, text?: string): { ok: true; action: Action; element: UiNode } | { ok: false; detail: string } {
  const elementId = session.marks.get(mark)
  const element = elementId ? findNode(session.last!.root, elementId) : undefined
  if (!element) return { ok: false, detail: `no mark ${mark} on the current screen; call device_observe with grounded=true` }
  const target = { snapshotId: session.last!.snapshotId, elementId: element.id }
  return { ok: true, element, action: Action.parse(text === undefined ? { type: "tap", target } : { type: "typeText", target, text }) }
}

function summarizeReport(report: RunReport) {
  return {
    runId: report.runId,
    case: report.caseKey,
    status: report.status,
    summary: report.summary,
    steps: report.steps.map(step => ({ step: step.index + 1, status: step.status, action: step.actionSummary, error: step.error })),
  }
}
