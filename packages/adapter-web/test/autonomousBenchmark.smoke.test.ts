import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AppTarget, evaluateAssertion, flatten, type UiNode } from "@uta/core"
import { WebDriver } from "../src"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"
import {
  TempArtifacts,
  discoverEnterpriseInventoryDefects,
  discoverGlobalAirwaysBookingDefects,
  discoverSaasAnalyticsDashboardDefects,
} from "./phase7BenchmarkApps"

// The seeded-defect steps live in ./phase7BenchmarkApps so that the ground-truth benchmark
// (phase7GroundTruth.benchmark.test.ts) scores exactly what these tests verify.
describe("Phase 7 Autonomous QA & Independent Benchmark Smoke Tests", () => {
  let server: Server
  let baseUrl: string
  let driver: WebDriver

  beforeAll(async () => {
    server = await startFixtureServer(0)
    const { port } = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${port}`

    const target = AppTarget.parse({
      platform: "web",
      baseUrl: `${baseUrl}/booking-app.html`,
    }) as Extract<AppTarget, { platform: "web" }>

    driver = new WebDriver(target, new TempArtifacts())
    await driver.start()
  }, 60_000)

  afterAll(async () => {
    await driver.stop()
    server.close()
  })

  it("Benchmark App 1: Autonomous testing of Enterprise Inventory Portal", async () => {
    const defects = await discoverEnterpriseInventoryDefects(driver, baseUrl)
    expect(defects.map(d => d.kind)).toEqual(expect.arrayContaining(["noop_button", "validation_bypass", "filter_inaccuracy"]))
  })

  it("Benchmark App 2: Autonomous testing of Global Airways Booking Application", async () => {
    const defects = await discoverGlobalAirwaysBookingDefects(driver, baseUrl)
    expect(defects.map(d => d.kind)).toEqual(expect.arrayContaining(["noop_button", "validation_bypass", "persistence_failure"]))
  })

  it("Benchmark App 3: Autonomous testing of SaaS Analytics & Team Dashboard", async () => {
    const defects = await discoverSaasAnalyticsDashboardDefects(driver, baseUrl)
    expect(defects.map(d => d.kind)).toEqual(expect.arrayContaining(["noop_button", "filter_inaccuracy"]))
  })

  it("Milestone F4: End-to-End Vision and Coordinate Fallback Execution on Canvas Control", async () => {
    // Navigate to canvas fixture
    await driver.perform({ type: "navigate", url: `${baseUrl}/canvas-control.html` })
    const obs = await driver.observe()
    expect(obs.app.location).toContain("canvas-control.html")

    // Verify accessibility failure: There is NO button node inside the canvas!
    const canvasNode = flatten(obs.root).find((n: UiNode) => n.testId === "control-canvas" || n.nativeClass === "canvas")
    expect(canvasNode).toBeDefined()
    expect(canvasNode?.children.length).toBe(0) // Zero accessible children!

    // Coordinate translation: canvas bounds + button offset [160, 80]
    const bounds = canvasNode?.bounds ?? { x: 0, y: 100 }
    const clickX = bounds.x + 160
    const clickY = bounds.y + 80

    const tapRes = await driver.perform({
      type: "tapPoint",
      x: clickX,
      y: clickY,
      reason: "Power Toggle button rendered on canvas",
    })
    expect(tapRes.ok).toBe(true)

    // Verify post-action state transition
    const postObs = await driver.observe()
    const statusTextNode = evaluateAssertion({ kind: "textContains", text: "Online" }, postObs)
    expect(statusTextNode.status).toBe("pass")
  })
})
