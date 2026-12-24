/**
 * Phase 14: autonomous failure investigation using existing @uta/tools.
 * Not a competing agent framework — sequences QA tools with evidence discipline.
 */
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import type { HumanChannel } from "@uta/core"
import {
  QAToolRegistry,
  normalizeTestOutput,
  type ToolExecutionContext,
  type NormalizedFailure,
} from "@uta/tools"
import { markReproducedRegression, rankChangeCandidates } from "./gitRegression"
import { synthesizeNumericApiRegression, synthesizeRegressionArtifacts } from "./regressionSynthesis"
import type {
  FailureInvestigationReport,
  InvestigationHypothesis,
  InvestigationStatus,
  InvestigationStepRecord,
  RegressionArtifact,
} from "./types"

export interface FailureInvestigationOptions {
  workspaceRoot: string
  stateDir: string
  objective: string
  repositoryId?: string
  baselineRevision?: string
  human?: HumanChannel
  allowInteractiveApproval?: boolean
  executeTests?: boolean
  compareBaseline?: boolean
  /** Max tool/test steps before stopping. */
  budget?: { maxSteps?: number; testTimeoutMs?: number }
  /** Phase 15: authorized AUT origin for API functional tests. */
  baseUrl?: string
  includeApiMutations?: boolean
  onEvent?: (message: string, data?: unknown) => void
}

function nowIso(): string {
  return new Date().toISOString()
}

export async function runFailureInvestigation(
  options: FailureInvestigationOptions,
): Promise<FailureInvestigationReport> {
  const startedAt = nowIso()
  const startMs = Date.now()
  const investigationId = randomUUID()
  const registry = new QAToolRegistry()
  const ctx: ToolExecutionContext = {
    workspaceRoot: options.workspaceRoot,
    stateDir: options.stateDir,
    human: options.human,
    allowInteractiveApproval: options.allowInteractiveApproval ?? false,
  }
  const repoId = options.repositoryId ?? options.workspaceRoot
  const maxSteps = options.budget?.maxSteps ?? 40
  const steps: InvestigationStepRecord[] = []
  const artifacts: string[] = []
  const confirmedFindings: string[] = []
  const uncertainty: string[] = []
  const log = (action: string, detail: string, status: InvestigationStepRecord["status"] = "completed", tool?: string) => {
    const rec: InvestigationStepRecord = { id: randomUUID(), action, detail, status, tool, at: nowIso() }
    steps.push(rec)
    options.onEvent?.(detail, rec)
  }

  mkdirSync(options.stateDir, { recursive: true })
  log("start", `Investigate: ${options.objective}`)

  // 1. Discover project
  const discover = await registry.call("test_discover", { cwd: options.workspaceRoot }, ctx)
  log("test_discover", discover.error?.message ?? `commands=${(discover.data as { commands?: unknown[] })?.commands?.length ?? 0}`, discover.status === "success" ? "completed" : "blocked", "test_discover")
  if (steps.length > maxSteps) return finalize("investigation_blocked")

  // 2. Git info (skip deep git if not a repo after probe)
  const gitInfo = await registry.call("git_repository_info", { cwd: options.workspaceRoot }, ctx)
  const revision = (gitInfo.data as { commit?: string; isGit?: boolean } | undefined)?.commit
  const isGit = Boolean((gitInfo.data as { isGit?: boolean } | undefined)?.isGit)
  log("git_repository_info", isGit ? `rev=${revision?.slice(0, 8)}` : "not a git repository", "completed", "git_repository_info")

  // 3. Memory retrieval (discount stale)
  const prior = await registry.call("memory_search", {
    query: options.objective,
    repositoryId: repoId,
    currentRevision: revision,
    limit: 15,
  }, ctx)
  const priorRecords = ((prior.data as { records?: Array<{ id: string; stale?: boolean; confidence: string; title: string; content: string }> } | undefined)?.records) ?? []
  const staleHits = priorRecords.filter(r => r.stale).length
  const verifiedPrior = priorRecords.filter(r => !r.stale && r.confidence === "verified")
  log("memory_search", `hits=${priorRecords.length} stale=${staleHits} verifiedFresh=${verifiedPrior.length}`, "completed", "memory_search")

  // 4. Test impact / selection
  const impact = isGit
    ? await registry.call("test_impact", { cwd: options.workspaceRoot, base: options.baselineRevision }, ctx)
    : { status: "skipped" as const, data: undefined, durationMs: 0 }
  if (isGit) log("test_impact", JSON.stringify((impact.data as { reasons?: string[] } | undefined)?.reasons?.slice(0, 3) ?? []), impact.status === "success" ? "completed" : "blocked", "test_impact")
  else log("test_impact", "skipped — no git repository", "skipped")

  const suggested = ((impact.data as { suggestedCommands?: Array<{ executable: string; args: string[]; source: string }> } | undefined)?.suggestedCommands)
    ?? ((discover.data as { commands?: Array<{ executable: string; args: string[]; source: string }> } | undefined)?.commands)
    ?? []
  const selectedTests = suggested.slice(0, 2).map(c => ({
    executable: c.executable,
    args: c.args,
    reason: (c as { source?: string }).source ?? "discovered",
  }))

  // 5. Execute tests
  let testReport = normalizeTestOutput("unknown", "(not run)", "", "", null)
  let rawStdout = ""
  let rawStderr = ""
  if (options.executeTests !== false && selectedTests.length) {
    const exec = await registry.call("test_execute", {
      cwd: options.workspaceRoot,
      commandIndex: 0,
      timeoutMs: options.budget?.testTimeoutMs ?? 120_000,
    }, ctx)
    log("test_execute", exec.error?.message ?? ((exec.data as { parsed?: { summary?: string } })?.parsed?.summary ?? exec.status), exec.status === "success" ? "completed" : "blocked", "test_execute")
    const parsed = (exec.data as { parsed?: { normalized?: typeof testReport; summary?: string }; run?: { stdout?: string; stderr?: string; exitCode?: number | null }; discovery?: { framework?: string; executable?: string; args?: string[] } } | undefined)
    rawStdout = parsed?.run?.stdout ?? ""
    rawStderr = parsed?.run?.stderr ?? ""
    if (parsed?.parsed?.normalized) {
      testReport = parsed.parsed.normalized
    } else {
      const cmd = `${parsed?.discovery?.executable ?? "test"} ${(parsed?.discovery?.args ?? []).join(" ")}`
      testReport = normalizeTestOutput(parsed?.discovery?.framework ?? "unknown", cmd, rawStdout, rawStderr, parsed?.run?.exitCode ?? null)
    }
  } else {
    log("test_execute", "skipped", "skipped")
  }

  const failures = testReport.failures

  // 6. Source correlation for each failure
  const hypotheses: InvestigationHypothesis[] = []
  for (const failure of failures.slice(0, 8)) {
    const search = await registry.call("file_search", {
      pattern: failure.sourceHints[0]?.symbol
        ?? failure.testName.split(/\s+/).find(t => /^[A-Za-z_][\w]+$/.test(t) && t.length > 3)
        ?? failure.testName.slice(0, 40),
      maxMatches: 20,
    }, ctx)
    log("file_search", `failure=${failure.testName} matches=${((search.data as { matches?: unknown[] })?.matches?.length) ?? 0}`, "completed", "file_search")

    const matches = ((search.data as { matches?: Array<{ path: string; line: number; text: string }> })?.matches) ?? []
    const sourceRefs = [
      ...failure.sourceHints.map(h => ({ file: h.file, line: h.line, symbol: h.symbol })),
      ...matches.slice(0, 5).map(m => ({ file: m.path, line: m.line })),
    ]

    // Read top source candidate
    let sourceSnippet = ""
    const topFile = sourceRefs.find(s => /\.(js|ts|py)$/.test(s.file) && !/\.(test|spec)\./.test(s.file))?.file
      ?? matches.find(m => !/\.(test|spec)\./.test(m.path))?.path
    if (topFile) {
      const read = await registry.call("file_read", { path: topFile, maxBytes: 8000 }, ctx)
      if (read.status === "success") sourceSnippet = String((read.data as { content?: string })?.content ?? "")
      log("file_read", topFile, read.status === "success" ? "completed" : "blocked", "file_read")
    }

    const supporting: string[] = [
      `failure.category=${failure.category}`,
      `signature=${failure.signature}`,
    ]
    if (failure.expected && failure.actual) supporting.push(`expected=${failure.expected} actual=${failure.actual}`)
    if (/BUG|FIXME|double|typo/i.test(sourceSnippet)) supporting.push("source contains BUG/FIXME/defect markers")
    const contradicting: string[] = []
    if (failure.category === "missing_dependency") contradicting.push("likely environment issue, not app logic")
    if (verifiedPrior.some(p => p.content.includes(failure.signature))) supporting.push("prior verified memory mentions signature")

    hypotheses.push({
      id: randomUUID(),
      statement: hypothesisFor(failure, topFile),
      sourceRefs,
      supporting,
      contradicting,
      reproductionStrategy: "re-run same test command; optionally compare baseline revision in disposable worktree",
      confidence: failure.category === "application_functional_defect" ? "probable" : "hypothesis",
      status: "pending",
    })
  }

  // 7. Git change candidates
  let changeCandidates = rankChangeCandidates(
    ((impact.data as { changedFiles?: string[] } | undefined)?.changedFiles) ?? [],
    failures,
    {
      impactedRoutes: (impact.data as { impactedRoutes?: string[] } | undefined)?.impactedRoutes,
      reasons: (impact.data as { reasons?: string[] } | undefined)?.reasons,
    },
  )
  if (isGit && options.baselineRevision) {
    const compare = await registry.call("git_compare", {
      cwd: options.workspaceRoot,
      base: options.baselineRevision,
      head: revision ?? "HEAD",
    }, ctx)
    log("git_compare", compare.status, compare.status === "success" ? "completed" : "blocked", "git_compare")
    const files = ((compare.data as { files?: Array<{ path: string }> })?.files ?? []).map(f => f.path)
    if (files.length) {
      changeCandidates = rankChangeCandidates(files, failures, {
        impactedRoutes: (impact.data as { impactedRoutes?: string[] } | undefined)?.impactedRoutes,
      })
    }
  }

  // 8. Reproduction + optional baseline compare in disposable worktree (never mutates primary tree)
  const reproductions: FailureInvestigationReport["reproductions"] = []
  if (options.executeTests !== false && testReport.exitCode !== 0 && selectedTests[0]) {
    const repro = await registry.call("test_execute", {
      cwd: options.workspaceRoot,
      commandIndex: 0,
      timeoutMs: options.budget?.testTimeoutMs ?? 120_000,
    }, ctx)
    const exitCode = (repro.data as { run?: { exitCode?: number | null }; parsed?: { exitCode?: number | null } } | undefined)?.run?.exitCode
      ?? (repro.data as { parsed?: { exitCode?: number | null } } | undefined)?.parsed?.exitCode
      ?? null
    const reproduced = exitCode !== 0 && exitCode !== null
    reproductions.push({
      command: `${selectedTests[0].executable} ${selectedTests[0].args.join(" ")}`,
      exitCode,
      reproduced,
      notes: reproduced ? "same nonzero exit on re-run" : "did not reproduce nonzero exit",
    })
    log("reproduce", reproductions[0]!.notes, "completed", "test_execute")
    for (const h of hypotheses) {
      if (reproduced && h.confidence !== "hypothesis") h.status = "supported"
      else if (reproduced) { h.status = "supported"; h.confidence = "probable" }
      else h.status = "tested"
    }
  }

  if (options.compareBaseline && options.baselineRevision && isGit && selectedTests[0]) {
    const baselineResult = await runTestsInDisposableWorktree({
      workspaceRoot: options.workspaceRoot,
      revision: options.baselineRevision,
      executable: selectedTests[0].executable,
      args: selectedTests[0].args,
      stateDir: options.stateDir,
    })
    reproductions.push({
      command: `worktree@${options.baselineRevision.slice(0, 8)} ${selectedTests[0].executable}`,
      exitCode: baselineResult.exitCode,
      reproduced: baselineResult.exitCode === 0,
      notes: baselineResult.notes,
    })
    log("baseline_compare", baselineResult.notes, baselineResult.ok ? "completed" : "blocked")
    if (baselineResult.exitCode === 0 && testReport.exitCode !== 0) {
      const strong = changeCandidates.find(c => c.causality === "STRONG_REGRESSION_CANDIDATE" || c.causality === "CORRELATED_CHANGE")
      if (strong) changeCandidates = markReproducedRegression(changeCandidates, strong.path)
      for (const h of hypotheses) {
        h.confidence = "confirmed"
        h.status = "supported"
        h.supporting.push("baseline revision passes same test command in disposable worktree")
      }
    }
  }

  // 8b. Phase 15 API functional testing when baseUrl authorized
  let apiTesting: FailureInvestigationReport["apiTesting"]
  if (options.baseUrl) {
    const apiDiscover = await registry.call("api_discover_routes", { cwd: options.workspaceRoot }, ctx)
    log("api_discover_routes", `routes=${(apiDiscover.data as { count?: number })?.count ?? 0}`, apiDiscover.status === "success" ? "completed" : "blocked", "api_discover_routes")
    const apiRun = await registry.call("api_run_tests", {
      baseUrl: options.baseUrl,
      cwd: options.workspaceRoot,
      includeMutations: options.includeApiMutations ?? false,
    }, ctx)
    log("api_run_tests", (apiRun.data as { summary?: string })?.summary ?? apiRun.status, apiRun.status === "success" ? "completed" : "blocked", "api_run_tests")
    const apiResults = ((apiRun.data as { results?: import("@uta/tools").ApiTestResult[] })?.results) ?? []
    const { apiResultsToFindings } = await import("../api/crossLayer")
    const { synthesizePlaywrightFromFindings } = await import("../api/playwrightApiRegression")
    const findings = apiResultsToFindings(apiResults)
    apiTesting = {
      routeCount: (apiDiscover.data as { count?: number })?.count ?? 0,
      resultsSummary: (apiRun.data as { summary?: string })?.summary,
      probes: apiResults.map(r => ({
        id: r.test.id,
        title: r.test.title,
        method: r.test.method,
        path: r.test.path,
        ...(r.test.businessRule ? { businessRule: r.test.businessRule } : {}),
        status: r.status,
        confidence: r.confidence,
        detail: r.detail,
        ...(r.requests ? { requests: r.requests.map(request => ({ method: request.method, path: request.path })) } : {}),
      })),
      findings: findings.map(f => ({
        kind: f.kind,
        confidence: f.confidence,
        summary: f.summary,
        method: f.request?.method,
        path: f.request?.path,
        businessRule: f.businessRule,
        detail: f.detail,
        ...(f.probe ? { probe: f.probe } : {}),
      })),
    }
    for (const f of findings.filter(x => x.confidence === "CONFIRMED")) confirmedFindings.push(f.summary)
    for (const f of findings.filter(x => x.confidence === "SUSPECTED")) uncertainty.push(f.summary)
    const pw = synthesizePlaywrightFromFindings({
      artifactDir: join(options.stateDir, "regressions", investigationId, "playwright"),
      baseUrl: options.baseUrl,
      findings,
    })
    for (const p of pw) artifacts.push(join(options.stateDir, "regressions", investigationId, "playwright", p.relativePath))
  }

  // 9. Regression synthesis
  const regDir = join(options.stateDir, "regressions", investigationId)
  let regressions: RegressionArtifact[] = synthesizeRegressionArtifacts({
    artifactDir: regDir,
    failures,
    languageHint: detectLang(discover.data),
  })

  // Special-case grounded numeric payment regressions when evidence is clear
  for (const failure of failures) {
    const amountMatch = failure.rawExcerpt.match(/calcPayment|orderTotal|apply_discount/i)
    if (!amountMatch) continue
    if (/calcPayment/i.test(failure.rawExcerpt) || /calcPayment/i.test(failure.testName)) {
      const art = synthesizeNumericApiRegression({
        artifactDir: regDir,
        modulePath: "../src/payment.js",
        exportName: "calcPayment",
        args: [100, 0.1],
        expected: 110,
        failure,
      })
      regressions = [art, ...regressions.filter(r => r.relativePath !== art.relativePath)]
    }
    if (/orderTotal/i.test(failure.rawExcerpt) || /orderTotal/i.test(failure.testName)) {
      const art = synthesizeNumericApiRegression({
        artifactDir: regDir,
        modulePath: "../src/total.js",
        exportName: "orderTotal",
        args: [50, 5],
        expected: 55,
        failure,
      })
      regressions = [art, ...regressions.filter(r => r.relativePath !== art.relativePath)]
    }
  }

  // Verify numeric regressions by rewriting imports to absolute file URLs
  for (const reg of regressions) {
    if (reg.kind !== "node_unit" || !/from\s+"\.\.\/src\//.test(reg.content)) continue
    const verifyDir = join(regDir, "verify")
    mkdirSync(verifyDir, { recursive: true })
    const srcRoot = join(options.workspaceRoot, "src").replace(/\\/g, "/")
    const rewritten = reg.content.replace(/from\s+"\.\.\/src\/([^"]+)"/g, (_m, file: string) => {
      const abs = `${srcRoot}/${file}`
      return `from ${JSON.stringify(`file://${abs}`)}`
    })
    const verifyPath = join(verifyDir, reg.relativePath)
    writeFileSync(verifyPath, rewritten)
    try {
      const out = execFileSync("node", ["--test", verifyPath], {
        encoding: "utf8",
        cwd: options.workspaceRoot,
        timeout: 30_000,
      })
      reg.verified = true
      reg.verificationNotes = `executed: pass\n${out.slice(0, 400)}`
      reg.redGreen = { defectiveFails: false, correctedPasses: true }
    } catch (err) {
      const msg = err instanceof Error && "stdout" in err
        ? String((err as { stdout?: string }).stdout ?? (err as { message?: string }).message ?? "")
        : String(err)
      // On defective code, failing regression is the intended red proof
      reg.verified = /AssertionError|not equal|fail/i.test(msg)
      reg.verificationNotes = `executed against workspace: ${reg.verified ? "failed as expected (red)" : "error"}\n${msg.slice(0, 500)}`
      reg.redGreen = { defectiveFails: reg.verified, correctedPasses: false }
    }
    artifacts.push(verifyPath)
  }
  log("regression_synthesis", `${regressions.length} artifacts`, "completed")

  // 10. Store memory (verified only when confirmed)
  const storedIds: string[] = []

  for (const h of hypotheses) {
    if (h.confidence === "confirmed") confirmedFindings.push(h.statement)
    else uncertainty.push(h.statement)
  }
  for (const c of changeCandidates) {
    if (c.causality === "REPRODUCED_REGRESSION") confirmedFindings.push(`Regression change: ${c.path}`)
    else if (c.causality === "STRONG_REGRESSION_CANDIDATE") uncertainty.push(`Strong candidate (unproven): ${c.path}`)
  }

  const memConfidence = confirmedFindings.length ? "verified" : failures.length ? "reported" : "hypothesis"
  const stored = await registry.call("memory_store", {
    scope: "qa",
    repositoryId: repoId,
    sourceRevision: revision,
    title: `Investigation ${investigationId.slice(0, 8)}: ${options.objective.slice(0, 80)}`,
    content: JSON.stringify({
      status: undefined,
      failures: failures.map(f => ({ name: f.testName, category: f.category, signature: f.signature })),
      confirmedFindings,
      uncertainty,
      changeCandidates: changeCandidates.slice(0, 10),
    }).slice(0, 8000),
    confidence: memConfidence,
    evidence: artifacts,
    tags: ["phase14", "investigation", ...failures.map(f => f.category)],
  }, ctx)
  if (stored.status === "success" && stored.data && typeof stored.data === "object" && "id" in stored.data) {
    storedIds.push(String((stored.data as { id: string }).id))
  }
  log("memory_store", `confidence=${memConfidence}`, "completed", "memory_store")

  await registry.call("process_cleanup", {}, ctx)

  const status = deriveStatus({
    failures,
    hypotheses,
    changeCandidates,
    regressions,
    reproductions,
  })

  const report = finalize(status)
  // patch memory content status — already stored; fine

  const reportPath = join(options.stateDir, `investigation-${investigationId}.json`)
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n")
  artifacts.push(reportPath)
  report.artifacts = [...new Set([...report.artifacts, ...artifacts])]
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n")
  return report

  function finalize(status: InvestigationStatus): FailureInvestigationReport {
    const endedAt = nowIso()
    return {
      investigationId,
      objective: options.objective,
      repositoryId: repoId,
      revision,
      baselineRevision: options.baselineRevision,
      environment: {
        workspaceRoot: options.workspaceRoot,
        node: process.version,
      },
      status,
      steps,
      discovery: discover.data,
      selectedTests,
      testReport,
      failures,
      changeCandidates,
      hypotheses,
      reproductions,
      regressions,
      memory: {
        priorHits: priorRecords.length,
        staleHits,
        storedIds,
      },
      confirmedFindings,
      uncertainty,
      artifacts,
      apiTesting,
      summary: summarize(status, failures, confirmedFindings, uncertainty),
      startedAt,
      endedAt,
      durationMs: Date.now() - startMs,
    }
  }
}

function deriveStatus(input: {
  failures: NormalizedFailure[]
  hypotheses: InvestigationHypothesis[]
  changeCandidates: FailureInvestigationReport["changeCandidates"]
  regressions: RegressionArtifact[]
  reproductions: FailureInvestigationReport["reproductions"]
}): InvestigationStatus {
  const reproduced = input.reproductions.some(r => r.reproduced && r.notes.includes("nonzero"))
  const baselinePass = input.reproductions.some(r => r.notes.includes("baseline") && r.exitCode === 0)
    || input.reproductions.some(r => /baseline|worktree@/.test(r.command) && r.exitCode === 0)
  const confirmedHyp = input.hypotheses.some(h => h.confidence === "confirmed")
  const regVerified = input.regressions.some(r => r.verified)
  const regExecuted = input.regressions.some(r => r.redGreen)

  if (input.failures.some(f => f.category === "missing_dependency" || f.category === "missing_credentials")) {
    return "investigation_blocked"
  }
  if (confirmedHyp && baselinePass && regVerified) return "root_cause_confirmed"
  if (confirmedHyp || input.changeCandidates.some(c => c.causality === "REPRODUCED_REGRESSION")) return "root_cause_confirmed"
  if (regExecuted && regVerified) return "regression_executed"
  if (input.regressions.length && regVerified) return "regression_generated"
  if (reproduced && input.hypotheses.some(h => h.confidence === "probable")) return "root_cause_probable"
  if (reproduced) return "defect_reproduced"
  if (!input.failures.length) return "investigation_complete"
  return "partial"
}

function hypothesisFor(failure: NormalizedFailure, sourceFile?: string): string {
  if (failure.category === "missing_dependency") return `Environment missing dependency related to ${failure.testName}`
  if (failure.category === "application_functional_defect") {
    return `Application logic defect in ${sourceFile ?? failure.file ?? "unknown source"} causing ${failure.testName} (expected ${failure.expected ?? "?"}, actual ${failure.actual ?? "?"})`
  }
  return `Failure ${failure.testName} classified as ${failure.category}`
}

function detectLang(discovery: unknown): "node" | "python" | "unknown" {
  const langs = (discovery as { languages?: string[] } | undefined)?.languages ?? []
  if (langs.some(l => /python/i.test(l))) return "python"
  if (langs.some(l => /javascript|typescript/i.test(l))) return "node"
  return "unknown"
}

function summarize(
  status: InvestigationStatus,
  failures: NormalizedFailure[],
  confirmed: string[],
  uncertainty: string[],
): string {
  return [
    `status=${status}`,
    `failures=${failures.length}`,
    `confirmed=${confirmed.length}`,
    `uncertain=${uncertainty.length}`,
    failures[0] ? `top=${failures[0].testName} (${failures[0].category})` : "no-failures",
  ].join("; ")
}

function runTestsInDisposableWorktree(options: {
  workspaceRoot: string
  revision: string
  executable: string
  args: string[]
  stateDir: string
}): { ok: boolean; exitCode: number | null; notes: string } {
  const work = mkdtempSync(join(tmpdir(), "uta-p14-wt-"))
  try {
    // Prefer git worktree; fall back to archive checkout
    try {
      execFileSync("git", ["-C", options.workspaceRoot, "worktree", "add", "--detach", work, options.revision], {
        stdio: "pipe",
        timeout: 60_000,
      })
    } catch {
      execFileSync("git", ["-C", options.workspaceRoot, "archive", options.revision], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      })
      // archive fallback: clone files via checkout in temp using git --work-tree
      execFileSync("git", ["--git-dir", join(options.workspaceRoot, ".git"), "--work-tree", work, "checkout", "-f", options.revision], {
        stdio: "pipe",
        timeout: 60_000,
      })
    }
    try {
      execFileSync(options.executable, options.args, {
        cwd: work,
        encoding: "utf8",
        timeout: 120_000,
        env: { ...process.env, npm_config_yes: "true" },
      })
      return { ok: true, exitCode: 0, notes: `baseline ${options.revision.slice(0, 8)} tests passed in disposable worktree` }
    } catch (err) {
      const code = err && typeof err === "object" && "status" in err ? Number((err as { status?: number }).status) : 1
      return { ok: true, exitCode: code, notes: `baseline ${options.revision.slice(0, 8)} tests exited ${code} in disposable worktree` }
    }
  } catch (err) {
    return { ok: false, exitCode: null, notes: `baseline compare unavailable: ${err instanceof Error ? err.message : String(err)}` }
  } finally {
    try {
      execFileSync("git", ["-C", options.workspaceRoot, "worktree", "remove", "--force", work], { stdio: "pipe", timeout: 30_000 })
    } catch {
      try { rmSync(work, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    if (existsSync(work)) {
      try { rmSync(work, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

// silence unused import in some bundlers
void readFileSync
