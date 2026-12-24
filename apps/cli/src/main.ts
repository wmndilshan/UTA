import { loadEnv } from "./env"
loadEnv()
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { Command, Option } from "commander"
import { appIdOf, RunMode, type AppTarget, type RunReport, type TestCase } from "@uta/core"
import { analyzeImpact, changedFiles, scanRepository } from "@uta/code-intel"
import { exploreApp, runAutonomousTestingSession, runCase, runFailureInvestigation, runQaToolWorkflow, SkillStore, type RunEvent } from "@uta/control-plane"
import { Gateway } from "@uta/gateway"
import { QAToolRegistry } from "@uta/tools"
import { tiersFromEnv } from "@uta/llm"
import { FileArtifactStore, listRuns, newRunDir, toJUnit, writeRunReport } from "@uta/reporting"
import { compileCase, draftCases, FileCaseStore, generateFormCases, generateSmokeSuite, loadCase, validateAgainstModel } from "@uta/testgen"
import { createDriver, listAndroidDevices, targetFrom, type TargetFlags } from "./compose"
import { TerminalHuman } from "./human"

const STATE_DIR = resolve(process.env.UTA_STATE_DIR ?? ".uta")
const RUNS_DIR = resolve(process.env.UTA_RUNS_DIR ?? ".runs")
const CASES_DIR = resolve(process.env.UTA_CASES_DIR ?? "testcases")

const STATUS_COLOR: Record<string, string> = { passed: "\x1b[32m", failed: "\x1b[31m", error: "\x1b[31m", incomplete: "\x1b[33m", blocked: "\x1b[35m", skipped: "\x1b[90m" }
const paint = (status: string) => `${STATUS_COLOR[status] ?? ""}${status.toUpperCase()}\x1b[0m`

function targetOptions(command: Command): Command {
  return command
    .addOption(new Option("-p, --platform <platform>", "web | android | ios").choices(["web", "android", "ios"]))
    .option("--url <url>", "web: base URL")
    .option("--channel <channel>", "web: installed browser channel, e.g. chrome")
    .option("--browser <engine>", "web: chromium | firefox | webkit")
    .option("--headed", "web: show the browser window")
    .option("--device <name>", "web: emulate a Playwright device, e.g. \"iPhone 13\"")
    .option("--locale <locale>", "web: browser locale, e.g. en-GB")
    .option("--timezone <id>", "web: timezone, e.g. Asia/Colombo")
    .option("--allow-host <hosts...>", "web: extra hosts the app may navigate to (base URL host is always allowed)")
    .option("--storage-state <file>", "web: start with saved cookies/localStorage (e.g. a login)")
    .option("--save-storage-state <file>", "web: save cookies/localStorage when the run ends")
    .option("--video", "web: record a video of the run")
    .option("--uploads-dir <dir>", "web: folder uploadFile may read from (default ./uploads)")
    .option("--package <name>", "android: application id")
    .option("--activity <name>", "android: launch activity (default: launcher)")
    .option("--apk <path>", "android: install this APK first")
    .option("--serial <serial>", "android: adb device serial or host:port (Wi-Fi ADB)")
    .option("--screenbridge <url>", "android: ScreenBridge base URL (e.g. http://127.0.0.1:3210)")
    .option("--screenbridge-token <token>", "android: ScreenBridge / ADB control token")
    .option("--preview", "android: open headed browser preview via ScreenBridge")
    .option("--no-preview", "android: do not open the ScreenBridge browser window")
    .option("--bridge-input", "android: route taps/swipes through ScreenBridge HTTP input")
    .option("--no-bridge-input", "android: keep taps on local adb")
    .option("--wifi <host[:port]>", "android: USB→Wi-Fi via ScreenBridge (default port 5555)")
    .option("--bundle <id>", "ios: bundle id")
    .option("--udid <udid>", "ios: simulator/device udid")
}

function printEvent(event: RunEvent): void {
  const prefix = event.step !== undefined ? `  [${event.step + 1}]` : "  "
  if (event.type === "step-start") console.log(`\n\x1b[1mstep ${event.step! + 1}\x1b[0m ${event.message}`)
  else if (event.type === "step-end") console.log(`${prefix} → ${paint(event.message)}`)
  else console.log(`${prefix} ${event.type}: ${event.message}`)
}

interface RunFlags extends TargetFlags {
  mode: string
  allowDestructive?: boolean
  interactive?: boolean
  approvalTimeout?: string
  screens: boolean
  trace?: boolean
  dismissOverlays?: boolean
}

/** A prompt timeout in ms, when the flag was given; otherwise the human waits for the terminal. */
function approvalTimeoutMs(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const ms = Number(value)
  return Number.isFinite(ms) && ms > 0 ? ms : undefined
}

async function runOne(testCase: TestCase, target: AppTarget, flags: RunFlags): Promise<RunReport> {
  const { runId, dir } = newRunDir(RUNS_DIR, testCase.key)
  const artifacts = new FileArtifactStore(dir)
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ case: testCase, target }, null, 2))
  console.log(`\n\x1b[1m▶ ${testCase.key}\x1b[0m ${testCase.title}  (${target.platform}: ${appIdOf(target)})`)
  const interactive = flags.interactive ?? process.stdin.isTTY
  const report = await runCase({
    ir: compileCase(testCase),
    driver: createDriver(target, artifacts, { trace: flags.trace }),
    appId: appIdOf(target),
    runId,
    mode: RunMode.parse(flags.mode),
    allowDestructive: flags.allowDestructive,
    human: interactive ? new TerminalHuman({ timeoutMs: approvalTimeoutMs(flags.approvalTimeout) }) : undefined,
    tiers: tiersFromEnv(),
    skills: new SkillStore(join(STATE_DIR, "skills.json")),
    screenshots: flags.screens,
    dismissOverlays: flags.dismissOverlays,
    checkpointPath: join(STATE_DIR, "checkpoints.sqlite"),
    onEvent: printEvent,
  })
  report.artifacts.push(...artifacts.saved)
  const files = writeRunReport(report, dir)
  console.log(`\n${paint(report.status)} ${report.caseKey}: ${report.summary}\n  report: ${files.html}`)
  return report
}

function finish(reports: RunReport[], junitPath?: string): void {
  if (junitPath) {
    writeFileSync(junitPath, toJUnit(reports))
    console.log(`junit: ${resolve(junitPath)}`)
  }
  const counts = reports.reduce<Record<string, number>>((acc, report) => ({ ...acc, [report.status]: (acc[report.status] ?? 0) + 1 }), {})
  console.log(`\nSummary: ${Object.entries(counts).map(([status, count]) => `${count} ${paint(status)}`).join(", ")}`)
  process.exitCode = reports.every(report => report.status === "passed") ? 0 : 1
}

const program = new Command().name("uta").description("Universal testing agent: web (Playwright), Android (adb), iOS (idb)")

targetOptions(program.command("run").description("Run test case files (YAML/JSON) or stored case keys"))
  .argument("<cases...>", "case files or keys in the cases directory")
  .option("-m, --mode <mode>", "auto | review-destructive | step-by-step", "review-destructive")
  .option("--allow-destructive", "allow destructive steps without asking")
  .option("--no-interactive", "never prompt; unanswerable approvals block the step")
  .option("--interactive", "prompt for approvals and guidance")
  .option("--approval-timeout <ms>", "a prompt left unanswered this long takes the safe choice (nothing is approved)")
  .option("--no-screens", "skip per-step screenshots")
  .option("--trace", "web: record a Playwright trace")
  .option("--no-dismiss-overlays", "never let recovery close covering pop-ups (fail instead)")
  .option("--junit <file>", "write a combined JUnit XML file")
  .action(async (inputs: string[], flags: RunFlags & { junit?: string }) => {
    const target = targetFrom(flags)
    const store = new FileCaseStore(CASES_DIR)
    const cases = inputs.map(input => (/\.(ya?ml|json)$/.test(input) ? loadCase(resolve(input)) : store.read(input)))
    const reports: RunReport[] = []
    for (const testCase of cases) {
      if (!testCase.platforms.includes(target.platform)) {
        console.log(`skip ${testCase.key}: not for ${target.platform}`)
        continue
      }
      reports.push(await runOne(testCase, target, flags))
    }
    finish(reports, flags.junit)
  })

targetOptions(program.command("smoke").description("Generate and run the deterministic smoke suite (launch + routes/deep links from source)"))
  .option("--repo <path>", "source repository to derive routes from")
  .option("--max-routes <n>", "cap generated route checks", "15")
  .option("--strict-console", "web: fail on console errors")
  .option("--junit <file>", "write JUnit XML", "")
  .option("--trace", "web: record Playwright traces")
  .action(async (flags: TargetFlags & { repo?: string; maxRoutes: string; strictConsole?: boolean; junit: string; trace?: boolean }) => {
    const target = targetFrom(flags)
    const model = flags.repo ? await scanRepository(flags.repo) : undefined
    const suite = generateSmokeSuite(model, { platform: target.platform, maxRoutes: Number(flags.maxRoutes), strictConsole: flags.strictConsole })
    console.log(`smoke suite: ${suite.length} case(s)${model ? ` from ${model.routes.length} routes in ${flags.repo}` : ""}`)
    const reports: RunReport[] = []
    for (const testCase of suite) reports.push(await runOne(testCase, target, { mode: "auto", interactive: false, screens: true, trace: flags.trace }))
    finish(reports, flags.junit || join(RUNS_DIR, "smoke-junit.xml"))
  })

targetOptions(program.command("explore").description("Crawl safe entry points from the launch screen and report what each opens"))
  .option("--max <n>", "maximum entry points to try", "8")
  .option("--include <words...>", "only tap labels containing these words")
  .option("--exclude <words...>", "never tap labels containing these words")
  .option("--save", "save visited screens as smoke test cases")
  .action(async (flags: TargetFlags & { max: string; include?: string[]; exclude?: string[]; save?: boolean }) => {
    const target = targetFrom(flags)
    const { dir } = newRunDir(RUNS_DIR, "explore")
    const driver = createDriver(target, new FileArtifactStore(dir))
    await driver.start()
    try {
      const report = await exploreApp(driver, { maxActions: Number(flags.max), include: flags.include, exclude: flags.exclude, onEvent: message => console.log(`  ${message}`) })
      writeFileSync(join(dir, "explore.json"), JSON.stringify(report, null, 2))
      const issues = report.screens.filter(screen => screen.issues.length)
      console.log(`\nexplored ${report.screens.length} screen(s) from "${report.start.title}", ${issues.length} with issues, ${report.skipped.length} skipped`)
      for (const screen of issues) console.log(`  \x1b[31m✗\x1b[0m via "${screen.via}": ${screen.issues.join("; ")}`)
      if (flags.save) {
        const store = new FileCaseStore(CASES_DIR)
        for (const testCase of report.cases) console.log(`  saved ${store.write({ ...testCase, key: `${target.platform.toUpperCase()}-${testCase.key}` })}`)
      }
      console.log(`  details: ${join(dir, "explore.json")}`)
      process.exitCode = issues.length ? 1 : 0
    } finally {
      await driver.stop()
    }
  })

targetOptions(program.command("autonomous-test").alias("test-app").description("Zero-script autonomous QA: discover features, synthesize workflows, execute tests, find bugs, reproduce failures, report quality"))
  .option("--objective <text>", "natural-language testing objective (e.g. inspect first 20 records)")
  .option("--max-actions <n>", "maximum interaction actions", "50")
  .option("--max-cases <n>", "maximum candidate test cases to run", "10")
  .option("--max-time <ms>", "maximum session runtime in ms", "120000")
  .option("--max-llm-calls <n>", "maximum LLM calls spent on case execution", "15")
  .option("--max-cost <usd>", "maximum estimated LLM spend on case execution", "1")
  .option("--allow-destructive", "allow destructive steps without asking")
  .option("--workspace <dir>", "authorized workspace for Phase 13 QA tools (git/command/memory)")
  .option("--skip-qa-tools", "disable Phase 13 workspace tool orchestration")
  .option("--resume-from <path>", "resume from autonomous-checkpoint.json or its artifact directory")
  .option("--approval-timeout <ms>", "a prompt left unanswered this long takes the safe choice (nothing is approved)")
  .option("--json", "output report as JSON")
  .action(async (flags: TargetFlags & { objective?: string; maxActions: string; maxCases: string; maxTime: string; maxLlmCalls?: string; maxCost?: string; allowDestructive?: boolean; json?: boolean; workspace?: string; skipQaTools?: boolean; resumeFrom?: string; approvalTimeout?: string }) => {
    const target = targetFrom(flags)
    const { dir } = newRunDir(RUNS_DIR, "autonomous")
    const driver = createDriver(target, new FileArtifactStore(dir))
    const interactive = process.stdin.isTTY
    await driver.start()
    try {
      const report = await runAutonomousTestingSession({
        driver,
        appId: appIdOf(target),
        target,
        objective: flags.objective,
        allowDestructive: flags.allowDestructive,
        human: interactive ? new TerminalHuman({ timeoutMs: approvalTimeoutMs(flags.approvalTimeout) }) : undefined,
        tiers: tiersFromEnv(),
        skills: new SkillStore(join(STATE_DIR, "skills.json")),
        artifactDir: join(dir, "phase11"),
        workspaceRoot: flags.workspace ? resolve(flags.workspace) : undefined,
        enableQaTools: flags.workspace ? !flags.skipQaTools : false,
        resumeFrom: flags.resumeFrom ? resolve(flags.resumeFrom) : undefined,
        budgets: {
          maxActions: Number(flags.maxActions),
          maxTestCases: Number(flags.maxCases),
          maxRuntimeMs: Number(flags.maxTime),
          maxLlmCalls: flags.maxLlmCalls === undefined ? undefined : Number(flags.maxLlmCalls),
          maxCostUsd: flags.maxCost === undefined ? undefined : Number(flags.maxCost),
        },
        onEvent: flags.json
          ? undefined
          : event => console.error(`  [${event.type.toUpperCase()}] ${event.message}`),
      })
      writeFileSync(join(dir, "autonomous-report.json"), JSON.stringify(report, null, 2))
      if (flags.json) {
        console.log(JSON.stringify(report, null, 2))
      } else {
        console.log(`\n\x1b[1mAutonomous QA Session Finished\x1b[0m`)
        console.log(`  ${report.summary}`)
        if (report.collectionProgress) {
          console.log(`  Collection: ${report.collectionProgress.detailVerified}/${report.collectionProgress.targetCount} detail_verified (${report.collectionProgress.status})`)
        }
        if (report.schedule) {
          console.log(`  Schedule: ${report.schedule.queued} queued, ${report.schedule.deferred} deferred (reserve ${report.schedule.reserveMs}ms)`)
        }
        if (report.defectDedup) {
          console.log(`  Defects: ${report.defectDedup.uniqueCount} unique / ${report.defectDedup.totalObservations} observations (dup rate ${report.defectDedup.duplicateRate})`)
        }
        if (report.checkpointPath) console.log(`  Checkpoint: ${report.checkpointPath}`)
        if (report.sessionArtifacts) console.log(`  Reports: ${report.sessionArtifacts.index} (per-case pages + junit.xml)`)
        console.log(`  LLM spend: ${report.budgetUsage.llmCalls} calls, ~$${report.budgetUsage.estimatedCostUsd.toFixed(4)} (stopped: ${report.stoppingReason})`)
        console.log(`  Objective completed: ${report.objectiveCompleted}`)
        console.log(`  Report: ${join(dir, "autonomous-report.json")}`)
      }
      process.exitCode = report.objectiveCompleted && !report.defects.some(d => d.status === "confirmed") ? 0 : 1
    } finally {
      await driver.stop()
    }
  })

program.command("analyze").description("Scan source with tree-sitter: screens, routes, test ids, forms")
  .argument("[repo]", "repository path", ".")
  .option("--json", "print the full AppModel as JSON")
  .action(async (repo: string, flags: { json?: boolean }) => {
    const model = await scanRepository(repo)
    if (flags.json) return console.log(JSON.stringify(model, null, 2))
    console.log(`platforms: ${model.platforms.join(", ") || "none"}`)
    if (model.android) console.log(`android: ${model.android.packageName ?? "?"} launcher=${model.android.launcherActivity ?? "?"} activities=${model.android.activities.length} deepLinks=${model.android.deepLinks.length}`)
    console.log(`routes (${model.routes.length}):`)
    for (const route of model.routes.slice(0, 40)) console.log(`  ${route.platform} ${route.path}${route.component ? ` → ${route.component}` : ""}  ${route.file}:${route.line ?? ""}`)
    console.log(`screens (${model.screens.length}): ${model.screens.slice(0, 30).map(screen => screen.name).join(", ")}`)
    console.log(`elements: ${model.elements.length} (${model.elements.filter(element => element.testId).length} with test ids), forms: ${model.forms.length}`)
    if (model.skipped.length) console.log(`skipped ${model.skipped.length} file(s), e.g. ${model.skipped[0]!.file}: ${model.skipped[0]!.reason}`)
  })

program.command("plan").description("Impact analysis of the working-tree diff → affected screens, routes and risk")
  .argument("[repo]", "repository path", ".")
  .option("--base <ref>", "diff against this ref", "HEAD")
  .action(async (repo: string, flags: { base: string }) => {
    const model = await scanRepository(repo)
    const impact = analyzeImpact(model, await changedFiles(repo, flags.base))
    console.log(`changed: ${impact.changedFiles.length} file(s); impacted: ${impact.impactedFiles.length}`)
    console.log(`risk: ${impact.risk}${impact.traits.length ? ` (${impact.traits.join(", ")})` : ""}`)
    for (const reason of impact.reasons) console.log(`  - ${reason}`)
    console.log(`screens: ${impact.screens.map(screen => screen.name).join(", ") || "none"}`)
    console.log(`routes to test: ${impact.routes.map(route => route.path).join(", ") || "none"}`)
  })

program.command("generate").description("Generate draft test cases (smoke + forms from source, plus model drafts from a story); review, then save")
  .addOption(new Option("-p, --platform <platform>").choices(["web", "android", "ios"]).default("web"))
  .option("--repo <path>", "source repository")
  .option("--story <text>", "user story / acceptance criteria / Gherkin text")
  .option("--diff", "draft cases for the working-tree diff (needs --repo and a model)")
  .option("--yes", "save without review")
  .action(async (flags: { platform: "web" | "android" | "ios"; repo?: string; story?: string; diff?: boolean; yes?: boolean }) => {
    const model = flags.repo ? await scanRepository(flags.repo) : undefined
    const drafts = [...generateSmokeSuite(model, { platform: flags.platform }), ...(model ? generateFormCases(model, flags.platform) : [])]
    const tiers = tiersFromEnv()
    if ((flags.story || flags.diff) && !tiers) console.log("no model configured (set OPENAI_API_KEY, ANTHROPIC_API_KEY, GOOGLE_API_KEY or DEEPSEEK_API_KEY); skipping model drafts")
    if (tiers && (flags.story || (flags.diff && model))) {
      try {
        const impact = flags.diff && model && flags.repo ? analyzeImpact(model, await changedFiles(flags.repo)) : undefined
        drafts.push(...await draftCases(tiers.strong, { platform: flags.platform, story: flags.story, impact, model }))
      } catch (err) {
        // Keep deterministic smoke/form drafts even when the LLM draft path fails (expired key, quota, etc.).
        console.log(`model drafts skipped: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    if (model) for (const issue of validateAgainstModel(drafts, model)) console.log(`  ⚠ ${issue.key} step ${issue.step}: ${issue.message}`)
    let keep = drafts.map(draft => draft.key)
    if (!flags.yes && process.stdin.isTTY) {
      const answer = await new TerminalHuman().ask({ kind: "reviewCases", cases: drafts.map(draft => ({ key: draft.key, title: draft.title, steps: draft.steps.map(step => `${step.action}${step.expected ? `  ⇒ ${step.expected}` : ""}`) })) })
      keep = answer.kind === "reviewCases" ? answer.approvedKeys : []
    }
    const store = new FileCaseStore(CASES_DIR)
    for (const draft of drafts.filter(candidate => keep.includes(candidate.key))) console.log(`saved ${store.write(draft)}`)
  })

targetOptions(program.command("caps").description("Show the capability matrix for a platform"))
  .action(async (flags: TargetFlags) => {
    const defaults: Record<string, TargetFlags> = { web: { url: "http://localhost" }, android: { package: "com.example" }, ios: { bundle: "com.example" } }
    const platform = flags.platform ?? "web"
    const target = targetFrom({ ...defaults[platform], ...flags, platform })
    const matrix = createDriver(target, new FileArtifactStore(join(STATE_DIR, "tmp"))).capabilities()
    console.log(`${matrix.platform} via ${matrix.driver}: observe=${matrix.observe} screenshot=${matrix.screenshot} logs=${matrix.logs}`)
    for (const [action, status] of Object.entries(matrix.actions)) console.log(`  ${action.padEnd(14)} ${status}`)
  })

program.command("devices").description("List adb devices").action(async () => {
  for (const device of await listAndroidDevices()) console.log(`${device.serial}\t${device.state}`)
})

program.command("runs").description("List recent runs").action(() => {
  for (const run of listRuns(RUNS_DIR).slice(0, 30)) console.log(`${run.report ? paint(run.report.status).padEnd(20) : "-".padEnd(11)} ${run.runId}  ${run.report?.summary ?? ""}`)
})

const toolCommand = program.command("tool").description("Gateway tool catalogue (same tools as the MCP server)")
toolCommand.command("list").action(() => {
  const gateway = new Gateway({
    createDriver,
    casesDir: CASES_DIR,
    runsDir: RUNS_DIR,
    stateDir: STATE_DIR,
    workspaceRoot: resolve(process.env.UTA_WORKSPACE_ROOT ?? process.cwd()),
    human: process.stdin.isTTY ? new TerminalHuman() : undefined,
  })
  for (const item of gateway.tools) console.log(`${item.name.padEnd(24)} [${item.risk}] ${item.description}`)
})
toolCommand.command("call").argument("<name>").argument("[json]", "input JSON", "{}").action(async (name: string, json: string) => {
  const gateway = new Gateway({
    createDriver,
    casesDir: CASES_DIR,
    runsDir: RUNS_DIR,
    stateDir: STATE_DIR,
    workspaceRoot: resolve(process.env.UTA_WORKSPACE_ROOT ?? process.cwd()),
    human: process.stdin.isTTY ? new TerminalHuman() : undefined,
    allowInteractiveApproval: Boolean(process.stdin.isTTY),
  })
  try {
    console.log(JSON.stringify(await gateway.call(name, JSON.parse(json)), null, 2))
  } finally {
    await gateway.close()
  }
})

program.command("inspect-workspace")
  .description("Phase 13: discover project type, test commands, and git status for a workspace")
  .argument("[dir]", "workspace root", ".")
  .option("--json", "JSON output")
  .action(async (dir: string, flags: { json?: boolean }) => {
    const root = resolve(dir)
    const registry = new QAToolRegistry()
    const ctx = { workspaceRoot: root, stateDir: STATE_DIR, allowInteractiveApproval: false }
    const discovery = await registry.call("test_discover", { cwd: root }, ctx)
    const git = await registry.call("git_repository_info", { cwd: root }, ctx)
    const status = await registry.call("git_status", { cwd: root }, ctx)
    const payload = { workspace: root, discovery: discovery.data, git: git.data, status: status.data }
    if (flags.json) console.log(JSON.stringify(payload, null, 2))
    else {
      const d = discovery.data as { frameworks?: string[]; commands?: Array<{ executable: string; args: string[]; source: string }> } | undefined
      console.log(`workspace: ${root}`)
      console.log(`frameworks: ${(d?.frameworks ?? []).join(", ") || "(none)"}`)
      for (const c of d?.commands ?? []) console.log(`  test: ${c.executable} ${c.args.join(" ")}  (${c.source})`)
      const g = git.data as { isGit?: boolean; branch?: string; commit?: string; dirty?: boolean } | undefined
      console.log(`git: ${g?.isGit ? `${g.branch}@${g.commit?.slice(0, 8)} dirty=${g.dirty}` : "not a repository"}`)
    }
  })

program.command("run-tests")
  .description("Phase 13: discover and execute project tests with structured results")
  .argument("[dir]", "workspace root", ".")
  .option("--index <n>", "command index from discovery", "0")
  .option("--timeout <ms>", "timeout ms", "180000")
  .option("--json", "JSON output")
  .action(async (dir: string, flags: { index: string; timeout: string; json?: boolean }) => {
    const root = resolve(dir)
    const registry = new QAToolRegistry()
    const result = await registry.call("test_execute", {
      cwd: root,
      commandIndex: Number(flags.index),
      timeoutMs: Number(flags.timeout),
    }, { workspaceRoot: root, stateDir: STATE_DIR, allowInteractiveApproval: false })
    if (flags.json) console.log(JSON.stringify(result, null, 2))
    else {
      console.log(`status: ${result.status}`)
      const parsed = (result.data as { parsed?: { summary?: string; failedNames?: string[] } } | undefined)?.parsed
      if (parsed) console.log(`result: ${parsed.summary}`)
      for (const name of parsed?.failedNames ?? []) console.log(`  fail: ${name}`)
      if (result.error) console.log(`error: ${result.error.code} ${result.error.message}`)
    }
    process.exitCode = result.status === "success" && ((result.data as { parsed?: { exitCode?: number | null } })?.parsed?.exitCode ?? 1) === 0 ? 0 : 1
  })

program.command("test-impact")
  .description("Phase 13: git-aware test selection from changed files")
  .argument("[dir]", "workspace root", ".")
  .option("--base <rev>", "compare base revision")
  .option("--json", "JSON output")
  .action(async (dir: string, flags: { base?: string; json?: boolean }) => {
    const root = resolve(dir)
    const registry = new QAToolRegistry()
    const result = await registry.call("test_impact", { cwd: root, base: flags.base }, {
      workspaceRoot: root,
      stateDir: STATE_DIR,
      allowInteractiveApproval: false,
    })
    if (flags.json) console.log(JSON.stringify(result, null, 2))
    else {
      console.log(`status: ${result.status}`)
      const data = result.data as {
        changedFiles?: string[]
        suggestedCommands?: Array<{ executable: string; args: string[]; source: string }>
        reasons?: string[]
      } | undefined
      console.log(`changed: ${(data?.changedFiles ?? []).join(", ") || "(none)"}`)
      for (const t of data?.suggestedCommands ?? []) console.log(`  test: ${t.executable} ${t.args.join(" ")}  (${t.source})`)
      for (const r of data?.reasons ?? []) console.log(`  reason: ${r}`)
    }
  })

const memoryCmd = program.command("memory").description("Phase 13: persistent QA memory")
memoryCmd.command("search")
  .argument("<query>")
  .option("--repo <id>", "repository id", process.cwd())
  .option("--json", "JSON output")
  .action(async (query: string, flags: { repo: string; json?: boolean }) => {
    const registry = new QAToolRegistry()
    const result = await registry.call("memory_search", { query, repositoryId: flags.repo, limit: 20 }, {
      workspaceRoot: resolve(flags.repo),
      stateDir: STATE_DIR,
    })
    if (flags.json) console.log(JSON.stringify(result, null, 2))
    else {
      const hits = (result.data as { records?: Array<{ title: string; stale?: boolean; confidence: string }> } | undefined)?.records ?? []
      for (const h of hits) console.log(`${h.stale ? "[stale] " : ""}${h.confidence.padEnd(10)} ${h.title}`)
      if (!hits.length) console.log("(no matches)")
    }
  })
memoryCmd.command("store")
  .requiredOption("--title <title>")
  .requiredOption("--content <text>")
  .option("--scope <scope>", "session|repository|qa|recovery", "qa")
  .option("--repo <id>", "repository id", process.cwd())
  .option("--revision <sha>")
  .action(async (flags: { title: string; content: string; scope: string; repo: string; revision?: string }) => {
    const registry = new QAToolRegistry()
    const result = await registry.call("memory_store", {
      title: flags.title,
      content: flags.content,
      scope: flags.scope,
      repositoryId: flags.repo,
      sourceRevision: flags.revision,
      confidence: "reported",
    }, { workspaceRoot: resolve(flags.repo), stateDir: STATE_DIR })
    console.log(JSON.stringify(result.data ?? result.error, null, 2))
  })
memoryCmd.command("list")
  .option("--repo <id>", "repository id", process.cwd())
  .option("--json", "JSON output")
  .action(async (flags: { repo: string; json?: boolean }) => {
    const registry = new QAToolRegistry()
    const result = await registry.call("memory_list", { repositoryId: flags.repo, limit: 50 }, {
      workspaceRoot: resolve(flags.repo),
      stateDir: STATE_DIR,
    })
    console.log(JSON.stringify(flags.json ? result : result.data, null, 2))
  })

program.command("qa-workflow")
  .description("Phase 13/14: multi-tool QA orchestration (discover → git → tests → memory; investigates when objective asks)")
  .argument("[dir]", "workspace root", ".")
  .option("--objective <text>", "testing objective")
  .option("--skip-tests", "skip test execution")
  .option("--baseline <rev>", "baseline revision for regression compare")
  .option("--compare-baseline", "run tests in disposable worktree at baseline")
  .option("--json", "JSON output")
  .action(async (dir: string, flags: { objective?: string; skipTests?: boolean; json?: boolean; baseline?: string; compareBaseline?: boolean }) => {
    const root = resolve(dir)
    const report = await runQaToolWorkflow({
      workspaceRoot: root,
      stateDir: STATE_DIR,
      repositoryId: root,
      objective: flags.objective ?? "inspect and test workspace",
      executeTests: !flags.skipTests,
      allowInteractiveApproval: false,
      baselineRevision: flags.baseline,
      compareBaseline: flags.compareBaseline ?? Boolean(flags.baseline),
    })
    if (flags.json) console.log(JSON.stringify(report, null, 2))
    else {
      for (const step of report.steps) console.log(`${step.status.padEnd(10)} ${step.tool.padEnd(22)} ${step.summary}`)
      if (report.investigation) {
        console.log(`\ninvestigation: ${report.investigation.status}`)
        console.log(`  ${report.investigation.summary}`)
      }
    }
  })

program.command("investigate")
  .description("Phase 14/15: autonomous failure investigation (tests → API → source → git → reproduce → regression)")
  .argument("[dir]", "workspace root", ".")
  .requiredOption("--objective <text>", "investigation objective")
  .option("--baseline <rev>", "passing baseline revision for disposable compare")
  .option("--compare-baseline", "compare tests at baseline in a disposable worktree")
  .option("--url <baseUrl>", "authorized AUT origin for API functional tests")
  .option("--api-mutations", "allow disposable API mutation probes (POST/PUT/PATCH/DELETE)")
  .option("--json", "JSON output")
  .action(async (dir: string, flags: {
    objective: string
    baseline?: string
    compareBaseline?: boolean
    url?: string
    apiMutations?: boolean
    json?: boolean
  }) => {
    const root = resolve(dir)
    const { dir: runDir } = newRunDir(RUNS_DIR, "investigate")
    const report = await runFailureInvestigation({
      workspaceRoot: root,
      stateDir: join(runDir, "investigation"),
      repositoryId: root,
      objective: flags.objective,
      baselineRevision: flags.baseline,
      compareBaseline: flags.compareBaseline ?? Boolean(flags.baseline),
      baseUrl: flags.url,
      includeApiMutations: flags.apiMutations,
      allowInteractiveApproval: Boolean(process.stdin.isTTY),
      human: process.stdin.isTTY ? new TerminalHuman() : undefined,
      onEvent: flags.json ? undefined : msg => console.error(`  [investigate] ${msg}`),
    })
    writeFileSync(join(runDir, "investigation-report.json"), JSON.stringify(report, null, 2))
    if (flags.json) console.log(JSON.stringify(report, null, 2))
    else {
      console.log(`\n${report.status}`)
      console.log(`  ${report.summary}`)
      console.log(`  failures: ${report.failures.length}`)
      for (const f of report.failures.slice(0, 5)) console.log(`    - ${f.category}: ${f.testName}`)
      for (const c of report.changeCandidates.slice(0, 5)) console.log(`  change: [${c.causality}] ${c.path}`)
      for (const h of report.hypotheses.slice(0, 3)) console.log(`  hypothesis (${h.confidence}): ${h.statement}`)
      if (report.apiTesting) {
        console.log(`  api: routes=${report.apiTesting.routeCount} ${report.apiTesting.resultsSummary ?? ""}`)
        for (const f of report.apiTesting.findings.slice(0, 5)) console.log(`    - [${f.confidence}] ${f.summary}`)
      }
      console.log(`  report: ${join(runDir, "investigation-report.json")}`)
    }
    process.exitCode = report.status === "investigation_blocked" ? 2 : report.failures.length ? 1 : 0
  })

program.parseAsync().catch(error => {
  console.error(`\x1b[31merror:\x1b[0m ${error instanceof Error ? error.message : error}`)
  process.exitCode = 2
})
