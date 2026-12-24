import { readFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { AppTarget } from "@uta/core"
import type { DiscoveredDefect } from "../../control-plane/src"
import { WebDriver } from "../src"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"
import { parseGroundTruthApps, requireGroundTruth } from "./groundTruth"
import { formatScoreMatrix, scoreDefectDetection } from "./defectScorer"
import {
  TempArtifacts,
  discoverEnterpriseInventoryDefects,
  discoverGlobalAirwaysBookingDefects,
  discoverSaasAnalyticsDashboardDefects,
} from "./phase7BenchmarkApps"

const GROUND_TRUTH_PATH = resolve(__dirname, "../../../fixtures/ground_truth_defects.json")
const BENCHMARK = "Phase 7 confusion matrix"

describe("Phase 7 ground-truth benchmark", () => {
  it("Milestone K: Independent Ground Truth Evaluation & Defect Confusion Matrix", async () => {
    // Existence only, so a missing file blocks before anything runs. The labels themselves
    // are not read until every discovery has finished (see ./groundTruthIsolation.test.ts).
    requireGroundTruth(GROUND_TRUTH_PATH, BENCHMARK)

    const server = await startFixtureServer(0)
    const { port } = server.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port}`
    const target = AppTarget.parse({
      platform: "web",
      baseUrl: `${baseUrl}/booking-app.html`,
    }) as Extract<AppTarget, { platform: "web" }>
    const driver = new WebDriver(target, new TempArtifacts())
    await driver.start()
    try {
      // The same discovery steps the deterministic smoke suite verifies, re-run here so the
      // matrix is always scored on a fresh pass.
      const discoveredByApp: Record<string, DiscoveredDefect[]> = {
        "enterprise-inventory": await discoverEnterpriseInventoryDefects(driver, baseUrl),
        "global-airways-booking": await discoverGlobalAirwaysBookingDefects(driver, baseUrl),
        "saas-analytics-dashboard": await discoverSaasAnalyticsDashboardDefects(driver, baseUrl),
      }

      const groundTruthApps = parseGroundTruthApps(readFileSync(GROUND_TRUTH_PATH, "utf-8"), BENCHMARK, "seededDefects")
      const scores = scoreDefectDetection(groundTruthApps, discoveredByApp)
      console.log(`\n${formatScoreMatrix("PHASE 7 INDEPENDENT BENCHMARK DEFECT CONFUSION MATRIX", scores)}\n`)

      // `supported` fails, and the printed matrix says why, if the ground truth labels no
      // defects or a discovery above is keyed by an application it does not label.
      expect(scores.supported).toBe(true)
      expect(scores.truePositives).toBeGreaterThanOrEqual(7)
      expect(scores.recall).toBeGreaterThanOrEqual(0.75)
      expect(scores.precision).toBeGreaterThanOrEqual(0.9)
    } finally {
      await driver.stop()
      server.close()
    }
  }, 120_000) // three discoveries plus scoring: the same 30s per app the smoke suite allows
})
