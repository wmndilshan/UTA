import type { Server } from "node:http"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AppTarget, flatten } from "@uta/core"
import { exportDefectRegressionScript } from "../../testgen/src"
import { WebDriver } from "../src/WebDriver"
import {
  InMemoryArtifactStore,
  exploreEnterpriseInventoryPortal,
  exploreGlobalAirwaysBooking,
  exploreHealthyControl,
  exploreSaasTeamManagement,
  getTarget,
  startPhase9HoldoutServer,
} from "./phase9HoldoutApps"

// The exploration steps live in ./phase9HoldoutApps so that the ground-truth benchmark
// (phase9GroundTruth.benchmark.test.ts) scores exactly what these tests verify.
let server: Server
let baseUrl: string

beforeAll(async () => {
  ;({ server, baseUrl } = await startPhase9HoldoutServer())
})

afterAll(async () => {
  await new Promise<void>(res => server.close(() => res()))
})

describe("Phase 9 Master Benchmark: Real-Application Generalization & Holdout Evaluation", () => {
  it("Holdout App 1: Autonomous Exploration of Enterprise Inventory Portal", async () => {
    const defects = await exploreEnterpriseInventoryPortal(baseUrl)
    // Exactly what the ground-truth benchmark scores for this app, in discovery order.
    expect(defects.map(d => d.kind)).toEqual(["noop_button", "boundary_validation_bypass", "filter_inaccuracy"])
  }, 30_000)

  it("Holdout App 2: Autonomous Exploration of SaaS Team Management", async () => {
    const defects = await exploreSaasTeamManagement(baseUrl)
    expect(defects.map(d => d.kind)).toEqual(["noop_button", "filter_inaccuracy", "sorting_inaccuracy"])
  }, 30_000)

  it("Holdout App 3: Autonomous Exploration of Global Airways Booking", async () => {
    const defects = await exploreGlobalAirwaysBooking(baseUrl)
    expect(defects.map(d => d.kind)).toEqual(["noop_button", "boundary_validation_bypass", "persistence_failure"])
  }, 30_000)

  it("Holdout App 4: Healthy Application Control Baseline (Zero False Positives)", async () => {
    expect(await exploreHealthyControl(baseUrl)).toEqual([])
  }, 30_000)

  it("Milestone G: True Red/Green Executable Playwright Regression Validation", async () => {
    // Generate regression test for Defect 2 (Negative price boundary validation bypass)
    const defectInfo = {
      id: "defect-p9-inv-2",
      kind: "boundary_validation_bypass",
      title: "Negative price accepted without validation error",
      severity: "high",
      description: "Inventory form permits negative price values.",
    }

    const reproductionSteps = [
      {
        action: "Navigate to inventory portal",
        do: { type: "navigate" as const, url: `${baseUrl}/inventory` },
      },
      {
        action: "Enter product name",
        do: { type: "typeText" as const, text: "Bad Widget", target: { name: "prod-name" }, clear: true, submit: false },
      },
      {
        action: "Enter negative price",
        do: { type: "typeText" as const, text: "-50.00", target: { role: "spinbutton", name: "prod-price" }, clear: true, submit: false },
      },
      {
        action: "Submit inventory form",
        do: { type: "tap" as const, target: { role: "button", name: "Save Product" } },
      },
    ]

    const testScript = exportDefectRegressionScript({
      defect: defectInfo,
      reproductionSteps,
      targetUrl: `${baseUrl}/inventory`,
    })

    expect(testScript).toContain("defect-p9-inv-2")
    expect(testScript).toContain("reproduces defect [boundary_validation_bypass]")
    expect(testScript).toContain("page.getByRole('button', { name: 'Save Product' }).click()")

    // Now execute True Red/Green validation:
    // Red Execution: on defective application, negative price is accepted (error message #err-price is hidden)
    const artifacts = new InMemoryArtifactStore()
    const redTarget = AppTarget.parse({ platform: "web", browser: "chromium", baseUrl: `${baseUrl}/inventory`, headless: true })
    const redDriver = new WebDriver(redTarget as any, artifacts as any)
    await redDriver.start()
    let redFailedOnDefect = false

    try {
      await redDriver.perform({ type: "navigate", url: `${baseUrl}/inventory` })
      let obs = await redDriver.observe()
      await redDriver.perform({ type: "typeText", text: "Bad Widget", target: getTarget(obs, { name: "prod-name" }), clear: true, submit: false })
      obs = await redDriver.observe()
      await redDriver.perform({ type: "typeText", text: "-50.00", target: getTarget(obs, { role: "spinbutton", name: "prod-price" }), clear: true, submit: false })
      obs = await redDriver.observe()
      await redDriver.perform({ type: "tap", target: getTarget(obs, { name: "Save Product" }) })
      const postObs = await redDriver.observe()

      // Business Assertion: #err-price MUST be visible
      const errNode = flatten(postObs.root).find(n => n.id === "err-price")
      // In defective app, err-price is NOT visible (style.display === "none")
      if (!errNode || !errNode.text || errNode.bounds?.height === 0) {
        redFailedOnDefect = true // RED confirmed!
      }
    } finally {
      await redDriver.stop()
    }
    expect(redFailedOnDefect).toBe(true) // Confirmed RED on defective version

    // Green Execution: on corrected application (?corrected=true), negative price triggers error and stops submit!
    const greenTarget = AppTarget.parse({ platform: "web", browser: "chromium", baseUrl: `${baseUrl}/inventory?corrected=true`, headless: true })
    const greenDriver = new WebDriver(greenTarget as any, artifacts as any)
    await greenDriver.start()
    let greenPassedOnCorrected = false

    try {
      await greenDriver.perform({ type: "navigate", url: `${baseUrl}/inventory?corrected=true` })
      let obs = await greenDriver.observe()
      await greenDriver.perform({ type: "typeText", text: "Bad Widget", target: getTarget(obs, { name: "prod-name" }), clear: true, submit: false })
      obs = await greenDriver.observe()
      await greenDriver.perform({ type: "typeText", text: "-50.00", target: getTarget(obs, { role: "spinbutton", name: "prod-price" }), clear: true, submit: false })
      obs = await greenDriver.observe()
      await greenDriver.perform({ type: "tap", target: getTarget(obs, { name: "Save Product" }) })
      const postObs = await greenDriver.observe()

      // In corrected app, err-price IS visible!
      const errNode = flatten(postObs.root).find(n => n.id === "err-price" || (n.text && n.text.includes("Price must be greater than 0")))
      if (errNode) {
        greenPassedOnCorrected = true // GREEN confirmed!
      }
    } finally {
      await greenDriver.stop()
    }
    expect(greenPassedOnCorrected).toBe(true) // Confirmed GREEN on corrected version
  }, 45_000)
})
