import { z } from "zod"
import {
  Assertion,
  TestCase,
  type Action,
  type ActionResult,
  type DeviceDriver,
  type Observation,
  type Signals,
  type StepReport,
  type TestCaseInput,
} from "@uta/core"
import { runCase } from "../runner"

export const FailureCategory = z.enum([
  "application_defect",
  "api_ui_mismatch",
  "timing_flakiness",
  "test_defect",
  "agent_planning_error",
  "driver_failure",
  "environment_failure",
  "network_dependency",
  "unsupported_capability",
  "unknown",
])
export type FailureCategory = z.infer<typeof FailureCategory>

export const DefectReport = z.object({
  id: z.string(),
  title: z.string(),
  category: FailureCategory,
  severity: z.enum(["critical", "major", "minor", "cosmetic"]),
  confidence: z.enum(["confirmed", "flaky", "suspected", "unreproducible"]),
  preconditions: z.array(z.string()).default([]),
  reproductionSteps: z.array(z.string()),
  expectedBehavior: z.string(),
  actualBehavior: z.string(),
  violatedAssertion: z.string().optional(),
  reproductionAttempts: z.number().int().default(0),
  successfulReproductions: z.number().int().default(0),
  signals: z.object({
    crashes: z.array(z.string()),
    consoleErrors: z.array(z.string()),
    networkErrors: z.array(z.string()),
  }),
  regressionCase: TestCase.optional(),
  playwrightScript: z.string().optional(),
  createdAt: z.string(),
})
export type DefectReport = z.infer<typeof DefectReport>

/**
 * Classifies an observed failure based on runtime signals, assertions, and execution results.
 */
export function classifyFailure(
  error: string | undefined,
  signals: Signals,
  failedStep?: StepReport,
  actionResult?: ActionResult
): FailureCategory {
  if (signals.crashes.length > 0 || signals.anrs.length > 0) {
    return "application_defect"
  }

  if (actionResult?.failure?.kind === "unsupported") {
    return "unsupported_capability"
  }

  if (actionResult?.failure?.kind === "denied") {
    return "environment_failure"
  }

  const errStr = (error ?? failedStep?.error ?? "").toLowerCase()

  if (errStr.includes("api/ui mismatch") || errStr.includes("payload mismatch") || errStr.includes("graphql error")) {
    return "api_ui_mismatch"
  }

  if (errStr.includes("intermittent") || errStr.includes("timing flakiness")) {
    return "timing_flakiness"
  }

  if (signals.networkErrors.some(netErr => /\b5\d{2}\b|internal server error/i.test(netErr))) {
    return "application_defect"
  }

  if (/econnrefused|network_error|net::err_internet_disconnected/i.test(errStr)) {
    return "network_dependency"
  }

  if (failedStep?.assertions?.some(a => a.status === "fail" && a.by === "deterministic")) {
    return "application_defect"
  }

  if (/planning failed|model error|invalid discriminator|unknown action/i.test(errStr)) {
    return "agent_planning_error"
  }

  if (/selector invalid|query malformed|target container not found/i.test(errStr)) {
    return "test_defect"
  }

  if (/stale_snapshot|device locked|driver crashed/i.test(errStr)) {
    return "driver_failure"
  }

  return "unknown"
}

export interface DefectInvestigationOptions {
  driver: DeviceDriver
  appId: string
  originalCase: TestCase
  failedStepIndex: number
  failedStep: StepReport
  signals: Signals
  maxReproductionAttempts?: number
  allowDestructive?: boolean
  /** Replay stays inside a read-only authorization when the original session did. */
  readOnly?: boolean
  minimizeSteps?: boolean
  maxMinimizationRounds?: number
  onLog?: (msg: string) => void
}

export interface MinimizeStepsOptions {
  driver: DeviceDriver
  appId: string
  originalCase: TestCase
  steps: TestCase["steps"]
  allowDestructive?: boolean
  readOnly?: boolean
  maxMinimizationRounds?: number
  onLog?: (msg: string) => void
}

/**
 * Minimizes reproduction steps using a delta-debugging approach.
 * Progressively attempts to prune prefix steps before the failing step,
 * verifying if the target defect still reproduces at the final step.
 */
export async function minimizeReproductionSteps(options: MinimizeStepsOptions): Promise<TestCase["steps"]> {
  const { driver, appId, originalCase, steps, allowDestructive = false, readOnly = false, maxMinimizationRounds = 5 } = options
  const log = options.onLog ?? (() => undefined)
  if (steps.length <= 1) return steps

  const failingStep = steps[steps.length - 1]!
  let candidates = steps.slice(0, -1)
  let rounds = 0

  log(`[delta-debugging] Starting step minimization with ${candidates.length} candidate prefix steps`)

  for (let i = 0; i < candidates.length && rounds < maxMinimizationRounds; i++) {
    rounds++
    // Try omitting candidate i
    const testSubset = [...candidates.slice(0, i), ...candidates.slice(i + 1), failingStep]
    const testCase = TestCase.parse({
      ...originalCase,
      key: `MIN-${Date.now().toString(36)}-${i}`,
      setup: { ...originalCase.setup, launch: true },
      steps: testSubset,
    })

    try {
      // Ensure driver starts from fresh state
      await driver.perform({ type: "launchApp", reset: false })

      const compileModule = await import("@uta/testgen")
      const ir = compileModule.compileCase(testCase)
      const report = await runCase({
        ir,
        driver,
        appId,
        mode: "auto",
        allowDestructive,
        readOnly,
        screenshots: false,
        verifyTimeoutMs: 200,
        maxAttempts: 1,
        externalDriver: true,
      })

      // If the run failed at the last step (failingStep), verify it failed at the target assertion/step,
      // NOT because a locator prerequisite was missing earlier or the final element wasn't reachable
      const lastReportStep = report.steps[report.steps.length - 1]
      const finalStepReproduced =
        (report.status === "failed" || report.status === "environment_error") &&
        lastReportStep &&
        lastReportStep.index === testSubset.length - 1 &&
        (failingStep.expect && failingStep.expect.length > 0
          ? lastReportStep.assertions.some(a => a.status === "fail")
          : lastReportStep.error !== undefined && !/nothing matches|not on screen|element not found/i.test(lastReportStep.error))

      if (finalStepReproduced) {
        log(`[delta-debugging] Pruned non-essential step ${i + 1} ("${candidates[i]?.action}") - failure still reproduces`)
        candidates = [...candidates.slice(0, i), ...candidates.slice(i + 1)]
        i-- // re-check at current index since list shifted
      } else {
        log(`[delta-debugging] Retained essential step ${i + 1} ("${candidates[i]?.action}")`)
      }
    } catch {
      // Replay threw unexpected error, retain step
      log(`[delta-debugging] Exception during candidate replay, retaining step ${i + 1}`)
    }
  }

  return [...candidates, failingStep]
}

/**
 * Investigates a failure by isolating reproduction steps, executing bounded replay,
 * determining persistence vs flakiness, and synthesizing a regression TestCase.
 */
export async function investigateDefect(options: DefectInvestigationOptions): Promise<DefectReport> {
  const {
    driver,
    appId,
    originalCase,
    failedStepIndex,
    failedStep,
    signals,
    maxReproductionAttempts = 2,
    minimizeSteps = true,
    maxMinimizationRounds = 5,
  } = options
  const log = options.onLog ?? (() => undefined)

  const defectId = `DEFECT-${Date.now().toString(36).toUpperCase()}`
  const category = classifyFailure(failedStep.error, signals, failedStep, failedStep.result)

  // Step minimization: slice up to the failing step, omitting redundant passive waits
  let relevantSteps = originalCase.steps.slice(0, failedStepIndex + 1).filter((s, idx) => {
    // Keep failing step and actionable steps, skip trailing non-essential waits
    if (idx === failedStepIndex) return true
    if (typeof s.do === "object" && s.do !== null && "type" in s.do && s.do.type === "wait") return false
    return true
  })

  // Delta debugging: prune independent non-essential prefix steps if requested
  if (minimizeSteps && relevantSteps.length > 2) {
    relevantSteps = await minimizeReproductionSteps({
      driver,
      appId,
      originalCase,
      steps: relevantSteps,
      allowDestructive: options.allowDestructive ?? false,
      readOnly: options.readOnly ?? false,
      maxMinimizationRounds,
      onLog: log,
    })
  }

  const reproductionSteps = relevantSteps.map((s, idx) => `Step ${idx + 1}: ${s.action}`)
  const failedAssertion = failedStep.assertions.find(a => a.status === "fail")
  const expectedBehavior = failedAssertion ? `Assertion expected: ${JSON.stringify(failedAssertion.assertion)}` : "Step executes successfully"
  const actualBehavior = failedStep.error ?? "Step failed with an unexpected error or assertion violation"

  log(`[${defectId}] Starting bounded reproduction (${maxReproductionAttempts} attempts) for category: ${category}`)

  // Create isolated reproduction TestCase
  const regressionInput: TestCaseInput = {
    key: `REG-${defectId}`,
    title: `Regression: ${originalCase.title} (Step ${failedStepIndex + 1})`,
    platforms: originalCase.platforms,
    tags: ["regression", "defect", category],
    setup: originalCase.setup,
    steps: relevantSteps,
    invariants: originalCase.invariants,
    source: "explore",
  }
  const regressionCase = TestCase.parse(regressionInput)

  let successfulReproductions = 0
  for (let attempt = 1; attempt <= maxReproductionAttempts; attempt++) {
    log(`[${defectId}] Replay attempt ${attempt}/${maxReproductionAttempts}...`)
    try {
      const compileModule = await import("@uta/testgen")
      const ir = compileModule.compileCase(regressionCase)
      const report = await runCase({
        ir,
        driver,
        appId,
        mode: "auto",
        allowDestructive: options.allowDestructive ?? false,
        readOnly: options.readOnly,
        screenshots: false,
        verifyTimeoutMs: 200,
        maxAttempts: 1,
        externalDriver: true,
      })

      if (report.status === "failed" || report.status === "environment_error") {
        successfulReproductions++
        log(`[${defectId}] Attempt ${attempt} reproduced the defect.`)
      } else {
        log(`[${defectId}] Attempt ${attempt} did not reproduce the defect (status: ${report.status}).`)
      }
    } catch (replayErr) {
      log(`[${defectId}] Attempt ${attempt} encountered error: ${String(replayErr)}`)
      successfulReproductions++
    }
  }

  let confidence: DefectReport["confidence"] = "unreproducible"
  if (successfulReproductions === maxReproductionAttempts) {
    confidence = "confirmed"
  } else if (successfulReproductions > 0) {
    confidence = "flaky"
  }

  let severity: DefectReport["severity"] = "major"
  if (signals.crashes.length > 0 || signals.anrs.length > 0) {
    severity = "critical"
  } else if (category === "environment_failure" || category === "test_defect") {
    severity = "minor"
  }

  return {
    id: defectId,
    title: `[${category.toUpperCase()}] ${failedStep.description} failed in ${originalCase.title}`,
    category,
    severity,
    confidence,
    preconditions: [`Target app: ${appId}`, `Platform: ${driver.platform}`],
    reproductionSteps,
    expectedBehavior,
    actualBehavior,
    violatedAssertion: failedAssertion ? JSON.stringify(failedAssertion.assertion) : undefined,
    reproductionAttempts: maxReproductionAttempts,
    successfulReproductions,
    signals: {
      crashes: [...signals.crashes, ...signals.anrs],
      consoleErrors: [...signals.consoleErrors],
      networkErrors: [...signals.networkErrors],
    },
    regressionCase,
    createdAt: new Date().toISOString(),
  }
}
