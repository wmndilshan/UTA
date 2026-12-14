import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { analyzeImpact, changedFiles, scanRepository } from "@uta/code-intel"
import { gitChangedFiles, gitRepositoryInfo } from "../git/gitTools"
import { resolveInWorkspace } from "../policy/paths"
import { failResult, okResult, type QAToolResult, type ToolExecutionContext } from "../types"
import { normalizeTestOutput, type NormalizedTestReport } from "./normalize"

export interface DiscoveredTestCommand {
  framework: string
  executable: string
  args: string[]
  cwd: string
  source: string
  confidence: "high" | "medium" | "low"
}

export interface ProjectTestProfile {
  languages: string[]
  packageManager?: "pnpm" | "npm" | "yarn"
  frameworks: string[]
  commands: DiscoveredTestCommand[]
  manifests: string[]
}

function readJson(path: string): Record<string, unknown> | undefined {
  try { return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> } catch { return undefined }
}

export function discoverTestCommands(ctx: ToolExecutionContext, cwd?: string): QAToolResult<ProjectTestProfile> {
  const started = Date.now()
  const root = resolveInWorkspace(ctx.workspaceRoot, cwd)
  if (!root.ok) return failResult("invalid_cwd", root.reason, started)

  const languages: string[] = []
  const frameworks: string[] = []
  const commands: DiscoveredTestCommand[] = []
  const manifests: string[] = []
  let packageManager: ProjectTestProfile["packageManager"]

  const pkgPath = join(root.path, "package.json")
  if (existsSync(pkgPath)) {
    manifests.push("package.json")
    languages.push("javascript/typescript")
    if (existsSync(join(root.path, "pnpm-lock.yaml")) || existsSync(join(root.path, "pnpm-workspace.yaml"))) packageManager = "pnpm"
    else if (existsSync(join(root.path, "yarn.lock"))) packageManager = "yarn"
    else packageManager = "npm"

    const pkg = readJson(pkgPath)
    const scripts = (pkg?.scripts ?? {}) as Record<string, string>
    const deps = { ...(pkg?.dependencies as object ?? {}), ...(pkg?.devDependencies as object ?? {}) } as Record<string, string>

    if (deps.vitest || /vitest/.test(JSON.stringify(scripts))) frameworks.push("vitest")
    if (deps.jest || scripts.test?.includes("jest")) frameworks.push("jest")
    if (deps.playwright || scripts["test:e2e"]?.includes("playwright")) frameworks.push("playwright")
    if (deps.mocha) frameworks.push("mocha")

    const runner = packageManager === "pnpm" ? "pnpm" : packageManager === "yarn" ? "yarn" : "npm"
    const runArgs = runner === "npm" ? ["run"] : runner === "yarn" ? ["run"] : []

    const prefer = ["test:unit", "test", "test:ci", "test:all"]
    for (const name of prefer) {
      if (scripts[name]) {
        commands.push({
          framework: frameworks[0] ?? "node",
          executable: runner,
          args: runner === "pnpm" ? [name] : [...runArgs, name],
          cwd: root.path,
          source: `package.json#scripts.${name}`,
          confidence: "high",
        })
        break
      }
    }
    if (deps.vitest && !commands.length) {
      commands.push({
        framework: "vitest",
        executable: runner === "pnpm" ? "pnpm" : "npx",
        args: runner === "pnpm" ? ["exec", "vitest", "run"] : ["vitest", "run"],
        cwd: root.path,
        source: "devDependency:vitest",
        confidence: "medium",
      })
    }
  }

  if (existsSync(join(root.path, "pyproject.toml")) || existsSync(join(root.path, "pytest.ini")) || existsSync(join(root.path, "requirements.txt"))) {
    languages.push("python")
    manifests.push(existsSync(join(root.path, "pytest.ini")) ? "pytest.ini" : "pyproject.toml")
    frameworks.push("pytest")
    commands.push({
      framework: "pytest",
      executable: "pytest",
      args: ["-q"],
      cwd: root.path,
      source: "python test layout",
      confidence: existsSync(join(root.path, "pytest.ini")) || existsSync(join(root.path, "tests")) ? "high" : "medium",
    })
  }

  if (existsSync(join(root.path, "Cargo.toml"))) {
    languages.push("rust")
    manifests.push("Cargo.toml")
    frameworks.push("cargo")
    commands.push({ framework: "cargo", executable: "cargo", args: ["test"], cwd: root.path, source: "Cargo.toml", confidence: "high" })
  }

  if (existsSync(join(root.path, "go.mod"))) {
    languages.push("go")
    manifests.push("go.mod")
    frameworks.push("go")
    commands.push({ framework: "go", executable: "go", args: ["test", "./..."], cwd: root.path, source: "go.mod", confidence: "high" })
  }

  return okResult({ languages, packageManager, frameworks, commands, manifests }, started)
}

export async function selectTestsForChanges(
  ctx: ToolExecutionContext,
  options: { cwd?: string; base?: string } = {},
): Promise<QAToolResult<{
  changedFiles: string[]
  suggestedCommands: DiscoveredTestCommand[]
  impactedRoutes: string[]
  reasons: string[]
}>> {
  const started = Date.now()
  const profile = discoverTestCommands(ctx, options.cwd)
  if (profile.status !== "success" || !profile.data) return failResult("discover_failed", profile.error?.message ?? "discover failed", started)

  const info = await gitRepositoryInfo(ctx, options.cwd)
  // When a base revision is supplied, compare base..HEAD; otherwise inspect the working tree.
  const changed = await gitChangedFiles(ctx, {
    cwd: options.cwd,
    base: options.base ?? "HEAD",
    head: options.base ? "HEAD" : undefined,
  })
  const changedPaths = ((changed.data as { files?: Array<{ path: string }> } | undefined)?.files ?? []).map(f => f.path)

  let impactedRoutes: string[] = []
  const reasons: string[] = []
  try {
    const model = await scanRepository(ctx.workspaceRoot)
    if (info.data?.isGit) {
      const files = changedPaths.length ? changedPaths : await changedFiles(ctx.workspaceRoot, options.base ?? "HEAD")
      const impact = analyzeImpact(model, files)
      impactedRoutes = impact.routes.map(r => r.path)
      reasons.push(...impact.reasons.slice(0, 8))
      reasons.push(`risk=${impact.risk}`)
    }
  } catch (err) {
    reasons.push(`code-intel unavailable: ${String(err)}`)
  }

  // Prefer unit/test commands; escalate later if needed. Rank by change proximity.
  const scored = profile.data.commands.map(cmd => {
    let score = cmd.confidence === "high" ? 30 : cmd.confidence === "medium" ? 20 : 10
    if (/unit|test:unit/.test(cmd.source) || cmd.args.includes("test:unit")) score += 25
    if (changedPaths.some(p => /\.(test|spec)\./.test(p)) && /test/.test(cmd.args.join(" "))) score += 20
    if (impactedRoutes.length && /e2e|playwright/.test(cmd.args.join(" "))) score += 15
    if (/e2e|playwright/.test(cmd.args.join(" ")) && !impactedRoutes.length) score -= 10
    return { cmd, score }
  }).sort((a, b) => b.score - a.score)

  const suggestedCommands = scored.slice(0, 3).map(s => s.cmd)
  if (changedPaths.some(p => /\.(test|spec)\./.test(p))) {
    reasons.push("changed files include test specs — prioritize unit/integration run")
  }
  if (impactedRoutes.length) reasons.push(`impacted routes: ${impactedRoutes.slice(0, 5).join(", ")}`)
  if (scored[0]) reasons.push(`selected ${scored[0].cmd.executable} ${scored[0].cmd.args.join(" ")} (score=${scored[0].score})`)

  return okResult({
    changedFiles: changedPaths,
    suggestedCommands,
    impactedRoutes,
    reasons,
    ranking: scored.map(s => ({ command: `${s.cmd.executable} ${s.cmd.args.join(" ")}`, score: s.score, source: s.cmd.source })),
  }, started)
}

export interface ParsedTestResult {
  framework: string
  command: string
  exitCode: number | null
  passed?: number
  failed?: number
  skipped?: number
  failedNames: string[]
  summary: string
  /** Phase 14 structured normalization (optional for back-compat callers). */
  normalized?: NormalizedTestReport
}

export function parseTestOutput(framework: string, command: string, stdout: string, stderr: string, exitCode: number | null): ParsedTestResult {
  const normalized = normalizeTestOutput(framework, command, stdout, stderr, exitCode)
  return {
    framework,
    command,
    exitCode,
    passed: normalized.passed,
    failed: normalized.failed,
    skipped: normalized.skipped,
    failedNames: normalized.failures.map(f => f.testName).slice(0, 30),
    summary: normalized.summary,
    normalized,
  }
}

export { normalizeTestOutput } from "./normalize"
export type { NormalizedFailure, NormalizedTestReport, NormalizedFailureCategory } from "./normalize"
