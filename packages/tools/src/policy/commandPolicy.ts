import type { CommandRiskClass } from "../types"

const READ_ONLY_GIT = new Set(["status", "log", "show", "diff", "branch", "blame", "rev-parse", "describe", "ls-files", "remote"])
const MUTATING_GIT = new Set(["checkout", "switch", "restore", "reset", "clean", "commit", "add", "stash", "rebase", "merge", "cherry-pick", "tag"])
const NETWORK_GIT = new Set(["push", "pull", "fetch", "clone"])

const DESTRUCTIVE_TOKENS = /\b(rm\s+-rf|rm\s+-fr|mkfs|dd\s+if=|shutdown|reboot|format|:(){:|:&};:)\b/i
const NETWORK_HINT = /\b(curl|wget|nc|ncat|ssh|scp|rsync|npm\s+publish|pnpm\s+publish|docker\s+push)\b/i
const CREDENTIAL_HINT = /\b(password|passwd|api[_-]?key|token|secret|credential|Authorization)\b/i

export interface ClassifiedCommand {
  riskClass: CommandRiskClass
  requiresApproval: boolean
  rationale: string
  shellRequired: boolean
}

/**
 * Evidence-based command risk classification for QA operations.
 * Package scripts can run arbitrary code — TEST_EXECUTION still requires project trust.
 */
export function classifyCommand(executable: string, args: string[], options?: { shell?: boolean }): ClassifiedCommand {
  const exe = executable.toLowerCase()
  const joined = [executable, ...args].join(" ")
  // Argv spawn treats argument characters literally. Shell metacharacters only matter when
  // shell mode is requested, or when invoking a shell with -c/-lc script text.
  const shellScript = (exe === "bash" || exe === "sh" || exe === "zsh" || exe.endsWith("/bash") || exe.endsWith("/sh"))
    && args.some(a => a === "-c" || a === "-lc")
  const shellRequired = Boolean(options?.shell) || shellScript

  if (DESTRUCTIVE_TOKENS.test(joined) || /\brm\b.*\s(-[a-z]*f|[a-z]*rf)/i.test(joined)) {
    return { riskClass: "DESTRUCTIVE_OPERATION", requiresApproval: true, rationale: "destructive filesystem/system pattern", shellRequired }
  }
  if (CREDENTIAL_HINT.test(joined) && !/\bgit\b/i.test(exe)) {
    return { riskClass: "CREDENTIAL_SENSITIVE", requiresApproval: true, rationale: "credential-sensitive tokens in command", shellRequired }
  }
  if (NETWORK_HINT.test(joined) || (exe === "git" && NETWORK_GIT.has((args[0] ?? "").replace(/^-*/, ""))) ) {
    return { riskClass: "NETWORK_OPERATION", requiresApproval: true, rationale: "network or remote git operation", shellRequired }
  }

  if (exe === "git") {
    const sub = (args.find(a => !a.startsWith("-")) ?? "").toLowerCase()
    if (NETWORK_GIT.has(sub)) {
      return { riskClass: "NETWORK_OPERATION", requiresApproval: true, rationale: `git ${sub}`, shellRequired }
    }
    if (MUTATING_GIT.has(sub) || (sub === "reset" && args.includes("--hard"))) {
      return { riskClass: "WORKSPACE_MODIFICATION", requiresApproval: true, rationale: `git ${sub} mutates worktree`, shellRequired }
    }
    if (READ_ONLY_GIT.has(sub) || sub === "") {
      return { riskClass: "READ_ONLY_INSPECTION", requiresApproval: false, rationale: `git ${sub || "inspection"}`, shellRequired }
    }
  }

  if (/\b(test|vitest|jest|pytest|playwright|mocha|cypress|cargo|gradle|mvn)\b/i.test(joined) ||
      (["pnpm", "npm", "yarn", "npx", "node"].includes(exe) && args.some(a => /^(test|test:|vitest)/.test(a)))) {
    return { riskClass: "TEST_EXECUTION", requiresApproval: false, rationale: "test framework / package test script", shellRequired }
  }

  if (/\b(dev|start|serve|preview)\b/i.test(joined) || args.includes("dev") || args.includes("start")) {
    return { riskClass: "LOCAL_PROCESS_LIFECYCLE", requiresApproval: false, rationale: "local process lifecycle", shellRequired }
  }

  if (["ls", "pwd", "cat", "head", "tail", "wc", "find", "rg", "grep", "echo", "which", "type", "node", "python", "python3"].includes(exe) &&
      !args.some(a => a.startsWith("-") && /[wf]/.test(a) && exe === "find")) {
    return { riskClass: "READ_ONLY_INSPECTION", requiresApproval: false, rationale: "read-only inspection utility", shellRequired }
  }

  if (shellRequired) {
    return { riskClass: "WORKSPACE_MODIFICATION", requiresApproval: true, rationale: "shell interpretation enabled", shellRequired }
  }

  return { riskClass: "LOCAL_PROCESS_LIFECYCLE", requiresApproval: false, rationale: "generic local command", shellRequired }
}

export function riskClassNeedsApproval(risk: CommandRiskClass, unattended: boolean): boolean {
  if (risk === "READ_ONLY_INSPECTION") return false
  if (risk === "TEST_EXECUTION" || risk === "LOCAL_PROCESS_LIFECYCLE") return false
  if (unattended) return true
  return risk === "WORKSPACE_MODIFICATION" || risk === "DESTRUCTIVE_OPERATION" || risk === "NETWORK_OPERATION" || risk === "CREDENTIAL_SENSITIVE"
}
