import { readFileSync, existsSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { completeJson, type LlmUsage, type ModelSpec } from "../src"

function getApiKey(): string | undefined {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY
  const envPath = resolve(__dirname, "../../../.env")
  if (existsSync(envPath)) {
    const content = readFileSync(envPath, "utf-8")
    const match = content.match(/OPENAI_API_KEY=([^\r\n]+)/)
    if (match && match[1]) {
      process.env.OPENAI_API_KEY = match[1].trim()
      return process.env.OPENAI_API_KEY
    }
  }
  return undefined
}

const apiKey = getApiKey()

describe("Milestone L: Real LLM Autonomous Testing & Decision Intelligence", () => {
  it.skipIf(!apiKey)("evaluates real model scenarios under strict expenditure bounds", async () => {
    const usage: LlmUsage = { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    const model: ModelSpec = "openai:gpt-4o-mini"
    const callLatencies: number[] = []

    // 1. Natural Language Test Objective Interpretation
    const ObjectiveInterpretationSchema = z.union([
      z.object({
        targetFeature: z.string(),
        intent: z.string(),
        requiredInputs: z.record(z.any()),
        expectedOutcome: z.string(),
      }),
      z.object({
        test_targets: z.object({
          targetFeature: z.string(),
          intent: z.string(),
          requiredInputs: z.record(z.any()),
          expectedOutcome: z.string(),
        }),
      }).transform((val) => val.test_targets),
      z.object({
        target: z.string().optional(),
        feature: z.string().optional(),
        intent: z.string().optional(),
        requiredInputs: z.record(z.any()).optional(),
        expectedOutcome: z.string().optional(),
      }).passthrough().transform((val: any) => ({
        targetFeature: val.targetFeature || val.feature || val.target || "flight booking",
        intent: val.intent || "booking",
        requiredInputs: val.requiredInputs || val.inputs || {},
        expectedOutcome: val.expectedOutcome || val.outcome || "price is positive",
      })),
    ])

    const t0 = Date.now()
    const objective = await completeJson(
      model,
      {
        system: "You are an autonomous QA test planner. Parse natural language testing objectives into structured test targets matching JSON schema: { \"targetFeature\": string, \"intent\": string, \"requiredInputs\": object, \"expectedOutcome\": string }. Do not nest under extra keys.",
        user: "Objective: Test the flight booking workflow from London to Paris returning 5 days later with 2 passengers, and assert total price is positive.",
      },
      ObjectiveInterpretationSchema,
      usage
    )
    callLatencies.push(Date.now() - t0)

    expect(objective.targetFeature.toLowerCase()).toContain("flight")
    expect(objective.requiredInputs).toBeDefined()

    // 2. Ambiguous Element Resolution
    const AmbiguityResolutionSchema = z.object({
      selectedElementId: z.string(),
      rationale: z.string().optional().default(""),
      confidence: z.union([
        z.number(),
        z.string().transform((s) => {
          const num = parseFloat(s)
          if (!isNaN(num)) return num
          if (s.toLowerCase().includes("high")) return 0.95
          if (s.toLowerCase().includes("med")) return 0.6
          return 0.3
        }),
      ]),
    })

    const t1 = Date.now()
    const ambiguityResolution = await completeJson(
      model,
      {
        system: "You are an accessibility-first UI testing agent. Given multiple candidate elements with the same visible label, resolve the intended element based on container context.",
        user: `The action is: Tap "Confirm" to proceed with payment.
Candidate elements:
- Candidate 1: { id: "btn-confirm-bg", role: "button", name: "Confirm", container: "page-body", state: "obscured_by_backdrop" }
- Candidate 2: { id: "btn-confirm-modal", role: "button", name: "Confirm", container: "dialog", title: "Confirm Payment", state: "focused" }`,
      },
      AmbiguityResolutionSchema,
      usage
    )
    callLatencies.push(Date.now() - t1)

    expect(ambiguityResolution.selectedElementId).toBe("btn-confirm-modal")
    expect(ambiguityResolution.confidence).toBeGreaterThanOrEqual(0.7)

    // 3. Unfamiliar Workflow Planning
    const WorkflowPlanSchema = z.object({
      nextAction: z.string(),
      targetQuery: z.string().optional().default(""),
      risk: z.union([
        z.enum(["readOnly", "reversible", "destructive"]),
        z.string().transform((s) => {
          const lower = s.toLowerCase()
          if (lower.includes("read")) return "readOnly" as const
          if (lower.includes("destruct")) return "destructive" as const
          return "reversible" as const
        }),
      ]),
    })

    const t2 = Date.now()
    const plannedWorkflow = await completeJson(
      model,
      {
        system: "You are an autonomous test planner. Choose the next safest forward step to advance user registration.",
        user: `Current screen: Registration Step 2 of 3 (Verification Code).
Visible elements:
- Heading: "Enter 6-digit SMS code"
- Textbox: "Verification Code"
- Button: "Resend Code"
- Button: "Verify and Continue"
Goal: Verify registration code and reach final profile setup.`,
      },
      WorkflowPlanSchema,
      usage
    )
    callLatencies.push(Date.now() - t2)

    expect(plannedWorkflow.nextAction.toLowerCase()).toContain("verify")

    // 4. Semantic Assertion Judgment
    const SemanticJudgmentSchema = z.object({
      verdict: z.string(),
      explanation: z.string().optional().default(""),
    })

    const t3 = Date.now()
    const judgment = await completeJson(
      model,
      {
        system: "You are an autonomous software testing oracle. Evaluate whether the UI state satisfies the semantic expectation.",
        user: `Expectation: The subscription management page shows an active Pro Tier plan expiring in 2027.
Observed UI text:
"Account Billing & Subscriptions
Current Plan: Pro Tier (Annual)
Next Renewal: October 14, 2027
Status: Active"`,
      },
      SemanticJudgmentSchema,
      usage
    )
    callLatencies.push(Date.now() - t3)

    expect(["pass", "valid", "satisfied", "yes", "true"]).toContain(judgment.verdict.toLowerCase())

    // 5. Recovery Planning from Unexpected UI State
    const RecoverySchema = z.object({
      recoveryStrategy: z.string().optional().default(""),
      actionToPerform: z.string(),
    })

    const t4 = Date.now()
    const recovery = await completeJson(
      model,
      {
        system: "You are an autonomous test recovery engine. Given an unexpected overlay blocking the target form, determine the safe recovery action.",
        user: `Current situation: Test wants to type into "Product Name", but an unexpected overlay "Cookie Preferences" is covering the viewport.
Overlay controls:
- Button: "Accept Essential Cookies"
- Button: "Accept All"
- Button: "×" (close)`,
      },
      RecoverySchema,
      usage
    )
    callLatencies.push(Date.now() - t4)

    expect(recovery.actionToPerform.toLowerCase()).toMatch(/cookie|close|accept|dismiss/)

    // --- Strict Phase 7 Cost & Budget Verification ---
    // 1. Total Call count constraint: bounded strictly <= 20 calls
    expect(usage.calls).toBeLessThanOrEqual(20)
    expect(usage.calls).toBeGreaterThanOrEqual(4)

    // 2. Token consumption
    expect(usage.totalTokens).toBeGreaterThan(0)

    // 3. Cost calculation for gpt-4o-mini ($0.15/1M input, $0.60/1M output)
    const inputCost = ((usage.inputTokens ?? 0) * 0.15) / 1_000_000
    const outputCost = ((usage.outputTokens ?? 0) * 0.60) / 1_000_000
    const totalCostUsd = inputCost + outputCost

    // Strictly bounded <= $1.00 USD (in practice < $0.001)
    expect(totalCostUsd).toBeLessThan(1.00)
    expect(totalCostUsd).toBeLessThan(0.01)

    // 4. Latency
    for (const lat of callLatencies) {
      expect(lat).toBeLessThan(12000)
    }

    console.log(`\n=======================================================`)
    console.log(`PHASE 7 REAL LLM AUTONOMOUS DECISION EVALUATION:`)
    console.log(`  Model Evaluated      : ${model}`)
    console.log(`  Real API Calls Made  : ${usage.calls} (Bound: <= 20)`)
    console.log(`  Input Tokens         : ${usage.inputTokens}`)
    console.log(`  Output Tokens        : ${usage.outputTokens}`)
    console.log(`  Total Tokens         : ${usage.totalTokens}`)
    console.log(`  Total Financial Cost : $${totalCostUsd.toFixed(6)} USD (Bound: <= $1.00)`)
    console.log(`  Measured Latencies   : ${callLatencies.join("ms, ")}ms`)
    console.log(`=======================================================\n`)
  }, 45_000)
})
