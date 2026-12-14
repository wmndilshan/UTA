import { realpathSync, existsSync } from "node:fs"
import { isAbsolute, join, normalize, resolve, sep } from "node:path"

/**
 * Resolve a user-supplied path and ensure it stays inside the authorized workspace.
 * Uses realpath to defeat symlink escapes (not naive string-prefix checks).
 */
export function resolveInWorkspace(workspaceRoot: string, requested?: string): { ok: true; path: string } | { ok: false; reason: string } {
  const root = resolve(workspaceRoot)
  let rootReal: string
  try {
    rootReal = existsSync(root) ? realpathSync(root) : root
  } catch {
    rootReal = root
  }

  const candidate = requested
    ? isAbsolute(requested) ? normalize(requested) : resolve(root, requested)
    : root

  let candidateReal: string
  try {
    // For non-existent paths, resolve the nearest existing ancestor then append remainder.
    candidateReal = existsSync(candidate) ? realpathSync(candidate) : resolveExistingAncestor(candidate)
  } catch (err) {
    return { ok: false, reason: `path resolution failed: ${String(err)}` }
  }

  const rootPrefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep
  if (candidateReal !== rootReal && !candidateReal.startsWith(rootPrefix)) {
    return { ok: false, reason: `path escapes authorized workspace: ${requested ?? "."}` }
  }
  return { ok: true, path: candidateReal === resolveExistingAncestor(candidate) && !existsSync(candidate) ? candidate : candidateReal }
}

function resolveExistingAncestor(path: string): string {
  let current = resolve(path)
  const parts: string[] = []
  while (!existsSync(current)) {
    const parent = resolve(current, "..")
    if (parent === current) break
    parts.unshift(current.slice(parent.length).replace(/^[/\\]/, ""))
    current = parent
  }
  try {
    current = realpathSync(current)
  } catch {
    /* keep */
  }
  return parts.length ? join(current, ...parts) : current
}
