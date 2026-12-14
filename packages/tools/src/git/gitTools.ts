import { existsSync } from "node:fs"
import { join } from "node:path"
import { runCommand } from "../command/runner"
import { resolveInWorkspace } from "../policy/paths"
import { failResult, okResult, type QAToolResult, type ToolExecutionContext } from "../types"

async function git(ctx: ToolExecutionContext, args: string[], cwd?: string): Promise<QAToolResult<{ stdout: string; stderr: string; exitCode: number | null }>> {
  const result = await runCommand({
    executable: "git",
    args,
    cwd,
    purpose: `git ${args[0] ?? ""}`,
    timeoutMs: 60_000,
  }, ctx)
  if (result.status !== "success" || !result.data) {
    return failResult(result.error?.code ?? "git_failed", result.error?.message ?? "git failed", Date.now() - result.durationMs, result.evidence)
  }
  return okResult({
    stdout: result.data.stdout,
    stderr: result.data.stderr,
    exitCode: result.data.exitCode,
  }, Date.now() - result.durationMs, result.evidence, result.truncated)
}

export async function gitRepositoryInfo(ctx: ToolExecutionContext, cwd?: string): Promise<QAToolResult<{
  isGit: boolean
  root?: string
  branch?: string
  commit?: string
  detached?: boolean
  dirty?: boolean
}>> {
  const started = Date.now()
  const rootResolved = resolveInWorkspace(ctx.workspaceRoot, cwd)
  if (!rootResolved.ok) return failResult("invalid_cwd", rootResolved.reason, started)
  if (!existsSync(join(rootResolved.path, ".git")) && !existsSync(join(ctx.workspaceRoot, ".git"))) {
    // Allow nested git via rev-parse
    const probe = await git(ctx, ["rev-parse", "--is-inside-work-tree"], cwd)
    if (probe.status !== "success" || probe.data?.exitCode !== 0) {
      return okResult({ isGit: false }, started)
    }
  }
  const branch = await git(ctx, ["rev-parse", "--abbrev-ref", "HEAD"], cwd)
  const commit = await git(ctx, ["rev-parse", "HEAD"], cwd)
  const status = await git(ctx, ["status", "--porcelain"], cwd)
  const detached = branch.data?.stdout.trim() === "HEAD"
  return okResult({
    isGit: true,
    root: rootResolved.path,
    branch: detached ? undefined : branch.data?.stdout.trim(),
    commit: commit.data?.exitCode === 0 ? commit.data.stdout.trim() : undefined,
    detached,
    dirty: Boolean(status.data?.stdout.trim()),
  }, started)
}

export async function gitStatus(ctx: ToolExecutionContext, cwd?: string) {
  const started = Date.now()
  const info = await gitRepositoryInfo(ctx, cwd)
  if (info.status !== "success" || !info.data?.isGit) {
    return okResult({ isGit: false, files: [] as Array<{ path: string; status: string }> }, started)
  }
  const porcelain = await git(ctx, ["status", "--porcelain=v1"], cwd)
  const files = (porcelain.data?.stdout ?? "")
    .split("\n")
    .map(l => l.trimEnd())
    .filter(Boolean)
    .map(line => ({
      status: line.slice(0, 2).trim() || line.slice(0, 2),
      path: line.slice(3).trim(),
    }))
  return okResult({
    ...info.data,
    files,
    staged: files.filter(f => /^[MADRCU]/.test(f.status)),
    unstaged: files.filter(f => /[MADRCU?]/.test(f.status.slice(-1)) || f.status.includes("?")),
    untracked: files.filter(f => f.status.includes("?")),
  }, started)
}

export async function gitDiff(ctx: ToolExecutionContext, options: { cwd?: string; staged?: boolean; revision?: string; path?: string } = {}): Promise<QAToolResult<{ diff: string; exitCode: number }>> {
  const started = Date.now()
  const args = ["diff", "--no-color"]
  if (options.staged) args.push("--cached")
  if (options.revision) args.push(options.revision)
  if (options.path) args.push("--", options.path)
  const result = await git(ctx, args, options.cwd)
  if (result.status !== "success") return failResult(result.error?.code ?? "git_failed", result.error?.message ?? "git diff failed", started, result.evidence)
  return okResult({ diff: result.data?.stdout ?? "", exitCode: result.data?.exitCode ?? 1 }, started, result.evidence, result.truncated)
}

export async function gitLog(ctx: ToolExecutionContext, options: { cwd?: string; limit?: number; path?: string } = {}): Promise<QAToolResult<{ commits: Array<{ hash?: string; author?: string; date?: string; subject: string }> }>> {
  const started = Date.now()
  const limit = Math.min(options.limit ?? 20, 100)
  const args = ["log", `-n${limit}`, "--pretty=format:%H%x09%an%x09%ad%x09%s", "--date=iso"]
  if (options.path) args.push("--", options.path)
  const result = await git(ctx, args, options.cwd)
  if (result.status !== "success") return failResult(result.error?.code ?? "git_failed", result.error?.message ?? "git log failed", started, result.evidence)
  const commits = (result.data?.stdout ?? "")
    .split("\n")
    .filter(Boolean)
    .map(line => {
      const [hash, author, date, ...rest] = line.split("\t")
      return { hash, author, date, subject: rest.join("\t") }
    })
  return okResult({ commits }, started)
}

export async function gitShow(ctx: ToolExecutionContext, revision: string, cwd?: string): Promise<QAToolResult<{ output: string }>> {
  const started = Date.now()
  const result = await git(ctx, ["show", "--stat", "--pretty=fuller", revision], cwd)
  if (result.status !== "success") return failResult(result.error?.code ?? "git_failed", result.error?.message ?? "git show failed", started, result.evidence)
  return okResult({ output: result.data?.stdout ?? "" }, started)
}

export async function gitBranches(ctx: ToolExecutionContext, cwd?: string): Promise<QAToolResult<{ branches: Array<{ name?: string; current: boolean }> }>> {
  const started = Date.now()
  const result = await git(ctx, ["branch", "-a", "--format=%(refname:short)\t%(HEAD)"], cwd)
  if (result.status !== "success") return failResult(result.error?.code ?? "git_failed", result.error?.message ?? "git branch failed", started, result.evidence)
  const branches = (result.data?.stdout ?? "").split("\n").filter(Boolean).map(line => {
    const [name, head] = line.split("\t")
    return { name, current: head === "*" }
  })
  return okResult({ branches }, started)
}

export async function gitChangedFiles(ctx: ToolExecutionContext, options: { cwd?: string; base?: string; head?: string } = {}): Promise<QAToolResult<{ files: Array<{ path: string; status: string }>; source: string }>> {
  const started = Date.now()
  const base = options.base ?? "HEAD"
  const head = options.head
  const args = head ? ["diff", "--name-status", base, head] : ["diff", "--name-status", base]
  // Also include unstaged/untracked via status when comparing working tree
  if (!head && base === "HEAD") {
    const status = await gitStatus(ctx, options.cwd)
    if (status.status === "success") {
      return okResult({
        files: (status.data as { files?: Array<{ path: string; status: string }> })?.files ?? [],
        source: "working-tree",
      }, started)
    }
  }
  const result = await git(ctx, args, options.cwd)
  if (result.status !== "success") return failResult(result.error?.code ?? "git_failed", result.error?.message ?? "git changed-files failed", started, result.evidence)
  const files = (result.data?.stdout ?? "")
    .split("\n")
    .filter(Boolean)
    .map(line => {
      const [status, ...pathParts] = line.split(/\s+/)
      return { status: status ?? "?", path: pathParts.join(" ") }
    })
  return okResult({ files, source: "revision-diff" }, started)
}

export async function gitCompareRevisions(ctx: ToolExecutionContext, base: string, head: string, cwd?: string): Promise<QAToolResult<{
  base: string
  head: string
  files: Array<{ path: string; status: string }>
  stat: string
}>> {
  const started = Date.now()
  const files = await gitChangedFiles(ctx, { cwd, base, head })
  const diff = await git(ctx, ["diff", "--stat", base, head], cwd)
  return okResult({
    base,
    head,
    files: files.status === "success" && files.data ? files.data.files : [],
    stat: diff.data?.stdout ?? "",
  }, started)
}

export async function gitBlame(ctx: ToolExecutionContext, file: string, cwd?: string): Promise<QAToolResult<{ blame: string }>> {
  const started = Date.now()
  const pathCheck = resolveInWorkspace(ctx.workspaceRoot, file)
  if (!pathCheck.ok) return failResult("path_escape", pathCheck.reason, started)
  const result = await git(ctx, ["blame", "--line-porcelain", file], cwd)
  if (result.status !== "success") return failResult(result.error?.code ?? "git_failed", result.error?.message ?? "git blame failed", started, result.evidence)
  return okResult({ blame: result.data?.stdout ?? "" }, started, result.evidence, true)
}

export async function gitFileHistory(ctx: ToolExecutionContext, file: string, limit = 20, cwd?: string) {
  return gitLog(ctx, { cwd, limit, path: file })
}
