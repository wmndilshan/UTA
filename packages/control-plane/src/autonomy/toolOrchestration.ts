/**
 * Phase 13/14: multi-tool QA orchestration used by autonomous sessions.
 * Inspects workspace → discovers tests → git impact → optional AUT start → run tests → memory.
 * When the objective looks like a failure investigation, delegates to runFailureInvestigation.
 */
import { join } from "node:path"
import {
  QAToolRegistry,
  type ToolExecutionContext,
  type QAToolResult,
} from "@uta/tools"
import { runFailureInvestigation } from "../investigation/investigationEngine"
import type { FailureInvestigationReport } from "../investigation/types"

export interface ToolOrchestrationReport {
  steps: Array<{ tool: string; status: string; summary: string }>
  discovery?: unknown
  git?: unknown
  impact?: unknown
  testExecution?: unknown
  memory?: unknown
  process?: unknown
  /** Phase 14 investigation report when objective requests failure analysis. */
  investigation?: FailureInvestigationReport
}

export async function runQaToolWorkflow(options: {
  workspaceRoot: string
  stateDir: string
  repositoryId?: string
  objective?: string
  startAut?: { executable: string; args?: string[]; readinessUrl?: string; cwd?: string }
  human?: ToolExecutionContext["human"]
  allowInteractiveApproval?: boolean
  executeTests?: boolean
  baselineRevision?: string
  compareBaseline?: boolean
  /** Phase 15: authorized AUT origin for API/cross-layer tests. */
  baseUrl?: string
  includeApiMutations?: boolean
}): Promise<ToolOrchestrationReport> {
  const objective = options.objective ?? ""
  const wantsApi =
    Boolean(options.baseUrl)
    || /api\s*(test|validat|contract)|http\s*endpoint|cross[- ]?layer|browser.*api|checkout totals|saving.*(success|disappear)/i.test(objective)
  if (/investigat|failing|root\s*cause|regress|why.*(fail|break)|defect/i.test(objective) || (wantsApi && options.baseUrl)) {
    const investigation = await runFailureInvestigation({
      workspaceRoot: options.workspaceRoot,
      stateDir: options.stateDir,
      repositoryId: options.repositoryId,
      objective: objective || "API functional testing",
      human: options.human,
      allowInteractiveApproval: options.allowInteractiveApproval,
      executeTests: options.executeTests,
      baselineRevision: options.baselineRevision,
      compareBaseline: options.compareBaseline ?? Boolean(options.baselineRevision),
      baseUrl: options.baseUrl,
      includeApiMutations: options.includeApiMutations,
    })
    return {
      steps: investigation.steps.map(s => ({
        tool: s.tool ?? s.action,
        status: s.status === "completed" ? "success" : s.status,
        summary: s.detail,
      })),
      discovery: investigation.discovery,
      git: { revision: investigation.revision },
      impact: { changeCandidates: investigation.changeCandidates },
      testExecution: investigation.testReport,
      memory: investigation.memory,
      investigation,
    }
  }

  const registry = new QAToolRegistry()
  const ctx: ToolExecutionContext = {
    workspaceRoot: options.workspaceRoot,
    stateDir: options.stateDir,
    human: options.human,
    allowInteractiveApproval: options.allowInteractiveApproval ?? false,
  }
  const steps: ToolOrchestrationReport["steps"] = []
  const push = (tool: string, result: QAToolResult) => {
    steps.push({
      tool,
      status: result.status,
      summary: result.error?.message
        ?? (typeof result.data === "object" && result.data && "summary" in (result.data as object)
          ? String((result.data as { summary?: string }).summary)
          : result.status),
    })
  }

  const report: ToolOrchestrationReport = { steps }

  const discover = await registry.call("test_discover", { cwd: options.workspaceRoot }, ctx)
  push("test_discover", discover)
  report.discovery = discover.data

  const gitInfo = await registry.call("git_repository_info", { cwd: options.workspaceRoot }, ctx)
  push("git_repository_info", gitInfo)
  const revision = (gitInfo.data as { commit?: string } | undefined)?.commit

  const prior = await registry.call("memory_search", {
    query: options.objective ?? "test",
    repositoryId: options.repositoryId ?? options.workspaceRoot,
    currentRevision: revision,
    limit: 10,
  }, ctx)
  push("memory_search", prior)
  report.memory = { prior: prior.data }

  const impact = await registry.call("test_impact", { cwd: options.workspaceRoot }, ctx)
  push("test_impact", impact)
  report.impact = impact.data
  report.git = gitInfo.data

  if (options.startAut) {
    const started = await registry.call("process_start", {
      executable: options.startAut.executable,
      args: options.startAut.args,
      cwd: options.startAut.cwd ?? options.workspaceRoot,
      purpose: "autonomous AUT start",
      readinessUrl: options.startAut.readinessUrl,
      readinessTimeoutMs: 45_000,
    }, ctx)
    push("process_start", started)
    report.process = started.data
  }

  if (options.baseUrl || wantsApi) {
    const routes = await registry.call("api_discover_routes", { cwd: options.workspaceRoot }, ctx)
    push("api_discover_routes", routes)
    if (options.baseUrl) {
      const apiRun = await registry.call("api_run_tests", {
        baseUrl: options.baseUrl,
        cwd: options.workspaceRoot,
        includeMutations: options.includeApiMutations ?? false,
      }, ctx)
      push("api_run_tests", apiRun)
      report.testExecution = { ...(report.testExecution as object ?? {}), api: apiRun.data }
    }
  }

  if (options.executeTests !== false) {
    const exec = await registry.call("test_execute", {
      cwd: options.workspaceRoot,
      timeoutMs: 180_000,
    }, ctx)
    push("test_execute", exec)
    report.testExecution = exec.data

    const parsed = (exec.data as { parsed?: { summary?: string; exitCode?: number | null; failedNames?: string[] } } | undefined)?.parsed
    const stored = await registry.call("memory_store", {
      scope: "qa",
      repositoryId: options.repositoryId ?? options.workspaceRoot,
      sourceRevision: revision,
      title: `Test run: ${parsed?.summary ?? exec.status}`,
      content: JSON.stringify({
        objective: options.objective,
        result: parsed,
        impact: impact.data,
      }).slice(0, 8000),
      confidence: exec.status === "success" && parsed?.exitCode === 0 ? "verified" : "reported",
      evidence: exec.evidence ?? [],
      tags: ["test_execute", "phase13", "phase15"],
    }, ctx)
    push("memory_store", stored)
  }

  // Always attempt cleanup of owned processes at end of orchestration
  const cleanup = await registry.call("process_cleanup", {}, ctx)
  push("process_cleanup", cleanup)

  // Persist orchestration summary artifact
  await registry.call("artifact_write", {
    relativePath: join("orchestration", `qa-workflow-${Date.now()}.json`),
    content: JSON.stringify(report, null, 2) + "\n",
  }, ctx)

  return report
}
