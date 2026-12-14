import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs"
import { join, relative, extname } from "node:path"
import { resolveInWorkspace } from "../policy/paths"
import { failResult, okResult, type QAToolResult, type ToolExecutionContext } from "../types"

const DEFAULT_IGNORE = new Set([
  "node_modules", ".git", "dist", "build", "coverage", ".next", "out", "target", "vendor", "__pycache__", ".venv",
])

export function fileList(
  ctx: ToolExecutionContext,
  options: { path?: string; maxDepth?: number; limit?: number; includeIgnored?: boolean } = {},
): QAToolResult<{ entries: Array<{ path: string; type: "file" | "dir"; size?: number }> }> {
  const started = Date.now()
  const root = resolveInWorkspace(ctx.workspaceRoot, options.path)
  if (!root.ok) return failResult("path_escape", root.reason, started)
  const maxDepth = options.maxDepth ?? 4
  const limit = options.limit ?? 500
  const entries: Array<{ path: string; type: "file" | "dir"; size?: number }> = []

  const walk = (dir: string, depth: number) => {
    if (entries.length >= limit || depth > maxDepth) return
    let children: string[]
    try { children = readdirSync(dir) } catch { return }
    for (const name of children) {
      if (entries.length >= limit) break
      if (!options.includeIgnored && DEFAULT_IGNORE.has(name)) continue
      if (name.startsWith(".") && name !== ".env.example") continue
      const abs = join(dir, name)
      let st
      try { st = statSync(abs) } catch { continue }
      const rel = relative(ctx.workspaceRoot, abs)
      if (st.isDirectory()) {
        entries.push({ path: rel, type: "dir" })
        walk(abs, depth + 1)
      } else if (st.isFile()) {
        entries.push({ path: rel, type: "file", size: st.size })
      }
    }
  }
  walk(root.path, 0)
  return okResult({ entries }, started)
}

export function fileStat(ctx: ToolExecutionContext, path: string): QAToolResult<{ path: string; exists: boolean; size?: number; mtimeMs?: number; isFile?: boolean }> {
  const started = Date.now()
  const resolved = resolveInWorkspace(ctx.workspaceRoot, path)
  if (!resolved.ok) return failResult("path_escape", resolved.reason, started)
  if (!existsSync(resolved.path)) return okResult({ path, exists: false }, started)
  const st = statSync(resolved.path)
  return okResult({ path, exists: true, size: st.size, mtimeMs: st.mtimeMs, isFile: st.isFile() }, started)
}

export function fileRead(
  ctx: ToolExecutionContext,
  path: string,
  options: { startLine?: number; endLine?: number; maxBytes?: number } = {},
): QAToolResult<{ path: string; content: string; startLine: number; endLine: number; truncated: boolean }> {
  const started = Date.now()
  const resolved = resolveInWorkspace(ctx.workspaceRoot, path)
  if (!resolved.ok) return failResult("path_escape", resolved.reason, started)
  if (!existsSync(resolved.path)) return failResult("not_found", `file not found: ${path}`, started)
  const maxBytes = options.maxBytes ?? 200_000
  let raw = readFileSync(resolved.path)
  let truncated = false
  if (raw.byteLength > maxBytes) {
    raw = raw.subarray(0, maxBytes)
    truncated = true
  }
  const text = raw.toString("utf8")
  const lines = text.split(/\r?\n/)
  const start = Math.max(1, options.startLine ?? 1)
  const end = Math.min(lines.length, options.endLine ?? lines.length)
  const slice = lines.slice(start - 1, end).join("\n")
  return okResult({ path, content: slice, startLine: start, endLine: end, truncated }, started, undefined, truncated)
}

export function textSearch(
  ctx: ToolExecutionContext,
  pattern: string,
  options: { glob?: string; regex?: boolean; maxMatches?: number; context?: number } = {},
): QAToolResult<{ matches: Array<{ path: string; line: number; text: string }> }> {
  const started = Date.now()
  const maxMatches = options.maxMatches ?? 50
  const re = options.regex ? new RegExp(pattern, "i") : null
  const listing = fileList(ctx, { maxDepth: 8, limit: 2000 })
  const matches: Array<{ path: string; line: number; text: string }> = []
  if (listing.status !== "success") return failResult("list_failed", listing.error?.message ?? "list failed", started)

  for (const entry of listing.data?.entries ?? []) {
    if (matches.length >= maxMatches) break
    if (entry.type !== "file") continue
    if (options.glob) {
      const ext = options.glob.replace(/^\*\./, ".")
      if (ext.startsWith(".") && extname(entry.path) !== ext) continue
    }
    const resolved = resolveInWorkspace(ctx.workspaceRoot, entry.path)
    if (!resolved.ok || !existsSync(resolved.path)) continue
    let content: string
    try {
      const buf = readFileSync(resolved.path)
      if (buf.byteLength > 512_000) continue
      content = buf.toString("utf8")
    } catch { continue }
    const lines = content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? ""
      const hit = re ? re.test(line) : line.toLowerCase().includes(pattern.toLowerCase())
      if (!hit) continue
      matches.push({ path: entry.path, line: i + 1, text: line.slice(0, 300) })
      if (matches.length >= maxMatches) break
    }
  }
  return okResult({ matches }, started)
}

/** Write only under an artifacts subdirectory of the workspace/state — never overwrite source blindly. */
export function artifactWrite(
  ctx: ToolExecutionContext,
  relativePath: string,
  content: string,
): QAToolResult<{ path: string }> {
  const started = Date.now()
  const safeRel = relativePath.replace(/^[/\\]+/, "")
  if (safeRel.includes("..")) return failResult("path_escape", "artifact path must not contain ..", started)
  const target = join(ctx.stateDir, "artifacts", safeRel)
  const check = resolveInWorkspace(ctx.stateDir, join("artifacts", safeRel))
  if (!check.ok) return failResult("path_escape", check.reason, started)
  mkdirSync(join(target, ".."), { recursive: true })
  writeFileSync(target, content)
  return okResult({ path: target }, started, [target])
}
