import { execFile } from "node:child_process"
import type { AppModel, RouteInfo, ScreenInfo } from "./model"

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"

const TRAITS: [string, RegExp][] = [
  ["auth", /auth|login|logout|sign.?in|sign.?up|password|token|session|oauth|otp/i],
  ["payment", /pay|checkout|billing|invoice|purchase|cart|order|stripe|price/i],
  ["persistence", /storage|database|repository|dao|cache|prefs|room|sqlite|localstorage|indexeddb/i],
  ["navigation", /route|router|navigation|navhost|navgraph|link/i],
  ["forms", /form|input|validation|validator|field/i],
  ["permissions", /permission|camera|location|notification|contacts/i],
]

export interface ImpactReport {
  changedFiles: string[]
  impactedFiles: string[]
  screens: ScreenInfo[]
  routes: RouteInfo[]
  traits: string[]
  risk: RiskLevel
  reasons: string[]
}

const READ_ONLY_GIT = new Set(["diff", "rev-parse", "merge-base", "ls-files"])

/** Runs an allow-listed, read-only git command (≈ iOS GitCommandRunner). */
export function git(cwd: string, args: string[]): Promise<string> {
  if (!READ_ONLY_GIT.has(args[0] ?? "")) return Promise.reject(new Error(`git ${args[0]} is not allowed`))
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, maxBuffer: 32 * 1024 * 1024, timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message))
      else resolve(stdout)
    })
  })
}

/** Files changed against `base` (default HEAD), plus uncommitted and untracked ones. */
export async function changedFiles(repo: string, base = "HEAD"): Promise<string[]> {
  const tracked = await git(repo, ["diff", "--name-only", base]).catch(() => "")
  const untracked = await git(repo, ["ls-files", "--others", "--exclude-standard"]).catch(() => "")
  const prefix = (await git(repo, ["rev-parse", "--show-prefix"]).catch(() => "")).trim()
  return [...new Set(`${tracked}\n${untracked}`.split("\n").map(line => line.trim()).filter(Boolean))]
    .map(file => (prefix && file.startsWith(prefix) ? file.slice(prefix.length) : file))
}

/**
 * Walks the reverse reference graph from the changed files to the screens and
 * routes a user would see, then classifies risk from the traits touched.
 */
export function analyzeImpact(model: AppModel, changed: string[], maxDepth = 4): ImpactReport {
  const reverse = new Map<string, Set<string>>()
  for (const [file, targets] of Object.entries(model.references)) {
    for (const target of targets) {
      if (!reverse.has(target)) reverse.set(target, new Set())
      reverse.get(target)!.add(file)
    }
  }
  const impacted = new Set(changed)
  let frontier = [...changed]
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next: string[] = []
    for (const file of frontier) for (const dependant of reverse.get(file) ?? []) {
      if (!impacted.has(dependant)) {
        impacted.add(dependant)
        next.push(dependant)
      }
    }
    frontier = next
  }

  const screens = model.screens.filter(screen => impacted.has(screen.file))
  const screenNames = new Set(screens.map(screen => screen.name))
  const routes = model.routes.filter(route => impacted.has(route.file) || (route.component && screenNames.has(route.component)))

  const reasons: string[] = []
  const traits = TRAITS.filter(([trait, pattern]) => {
    const hit = changed.find(file => pattern.test(file) || (model.declarations[file] ?? []).some(symbol => pattern.test(symbol)))
    if (hit) reasons.push(`${trait}: ${hit}`)
    return Boolean(hit)
  }).map(([trait]) => trait)

  let risk: RiskLevel = changed.length === 0 ? "LOW" : "MEDIUM"
  if (traits.includes("navigation") || traits.includes("forms") || screens.length > 3) risk = "HIGH"
  if (traits.includes("auth") || traits.includes("payment")) risk = "CRITICAL"
  if (changed.length > 0 && screens.length === 0 && traits.length === 0) {
    risk = "LOW"
    reasons.push("no user-facing screen reached from the change")
  }
  return { changedFiles: changed, impactedFiles: [...impacted], screens, routes, traits, risk, reasons }
}
