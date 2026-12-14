import { readFileSync, existsSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import { emptySignals, type Observation, type UiNode } from "@uta/core"
import { completeJson, type LlmUsage, type ModelSpec } from "../src"

// Load OPENAI_API_KEY from process.env or .env file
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

describe("Milestone J: Bounded Real LLM Evaluation", () => {
  it.skipIf(!apiKey)("executes bounded real model calls for semantic form discovery & expectation judging", async () => {
    const usage: LlmUsage = { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 }
    const model: ModelSpec = "openai:gpt-4o-mini"
    const callLatencies: number[] = []

    // Call 1: Structured JSON form constraint discovery
    const FormAnalysisSchema = z.object({
      formPurpose: z.string(),
      fields: z.array(z.object({
        name: z.string(),
        type: z.string().optional(),
        required: z.boolean().optional(),
        inferredType: z.string().optional(),
        validationConstraint: z.string().optional(),
      })),
      recommendedBoundaryValues: z.union([
        z.array(z.string()),
        z.record(z.any()),
      ]).optional(),
    })

    const formPrompt = `Analyze this checkout form accessible tree and discover input constraints:
[form] "Shipping Details"
  [textbox] "Street Address *" (required)
  [textbox] "Postal / ZIP Code *" (format: 5 digits or alphanumeric)
  [textbox] "Delivery Instructions" (optional, max 100 characters)
  [combobox] "Shipping Speed" (options: Standard 3-5 days, Express 1-2 days)`

    const t0 = Date.now()
    const formAnalysis = await completeJson(
      model,
      {
        system: `You are an autonomous test generation engineer analyzing UI form constraints.
Output strictly valid JSON matching this structure:
{"formPurpose": "short description", "fields": [{"name": "field name", "type": "field type", "required": true}], "recommendedBoundaryValues": ["boundary test 1", "boundary test 2"]}`,
        user: formPrompt,
      },
      FormAnalysisSchema,
      usage,
    )
    callLatencies.push(Date.now() - t0)

    expect(formAnalysis).toBeDefined()
    expect(formAnalysis.fields.length).toBeGreaterThanOrEqual(3)

    // Call 2: Natural-language expectation judgement
    const VerdictSchema = z.object({
      verdict: z.string(),
      reason: z.string(),
    })

    const observationTree: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        { id: "h1", role: "heading", name: "Order Summary", enabled: true, children: [] },
        { id: "item-1", role: "text", text: "Alpha Laptop Pro - $1299.99", enabled: true, children: [] },
        { id: "item-2", role: "text", text: "Standard Shipping - Free", enabled: true, children: [] },
        { id: "tot", role: "text", text: "Total Charged: $1299.99", enabled: true, children: [] },
        { id: "btn-confirm", role: "button", name: "Place Order", enabled: true, children: [] },
      ],
    }

    const t1 = Date.now()
    const judgement = await completeJson(
      model,
      {
        system: "You are an autonomous test oracle. Evaluate whether the expectation is satisfied by the UI elements. Reply with valid JSON only.",
        user: `Expectation: The order summary displays the item price and a non-zero total.\nElements:\n- Heading: Order Summary\n- Text: Alpha Laptop Pro - $1299.99\n- Text: Total Charged: $1299.99\n- Button: Place Order`,
      },
      VerdictSchema,
      usage,
    )
    callLatencies.push(Date.now() - t1)

    expect(["pass", "valid", "satisfied", "yes", "true"]).toContain(judgement.verdict.toLowerCase())
    expect(judgement.reason).toBeDefined()

    // --- Strict Budget & Bounds Verification ---
    // 1. Call count constraint: bounded strictly <= 15 calls
    expect(usage.calls).toBeGreaterThanOrEqual(2)
    expect(usage.calls).toBeLessThanOrEqual(15)

    // 2. Token consumption verification
    expect(usage.totalTokens).toBeGreaterThan(0)
    expect(usage.inputTokens).toBeGreaterThan(0)
    expect(usage.outputTokens).toBeGreaterThan(0)

    // 3. Cost calculation for gpt-4o-mini ($0.15/1M input, $0.60/1M output)
    const inputCost = ((usage.inputTokens ?? 0) * 0.15) / 1_000_000
    const outputCost = ((usage.outputTokens ?? 0) * 0.60) / 1_000_000
    const totalCostUsd = inputCost + outputCost

    // Must be well within the $1.00 bound
    expect(totalCostUsd).toBeLessThan(1.00)
    expect(totalCostUsd).toBeLessThan(0.01) // In fact, < $0.001

    // 4. Latency verification: each call took < 10 seconds
    for (const lat of callLatencies) {
      expect(lat).toBeLessThan(10000)
    }

    console.log(`[Milestone J Real LLM Verification] Calls: ${usage.calls}, Tokens: ${usage.totalTokens} (in: ${usage.inputTokens}, out: ${usage.outputTokens}), Total Cost: $${totalCostUsd.toFixed(6)}, Latencies: ${callLatencies.join("ms, ")}ms`)
  }, 30_000)
})
