import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import type { DiscoveredDefect } from "../../control-plane/src"
import { parseGroundTruthApps, requireGroundTruth } from "./groundTruth"
import { formatScoreMatrix, scoreDefectDetection } from "./defectScorer"
import {
  exploreEnterpriseInventoryPortal,
  exploreGlobalAirwaysBooking,
  exploreHealthyControl,
  exploreSaasTeamManagement,
  startPhase9HoldoutServer,
} from "./phase9HoldoutApps"

const GROUND_TRUTH_PATH = resolve(__dirname, "../../../fixtures/phase9_ground_truth_defects.json")
const BENCHMARK = "Phase 9 confusion matrix"

describe("Phase 9 ground-truth benchmark", () => {
  it("Milestone L: Benchmark Confusion Matrix & Hidden Ground Truth Evaluation", async () => {
    // Existence only, so a missing file blocks before anything runs. The labels themselves
    // are not read until every exploration has finished (see ./groundTruthIsolation.test.ts).
    requireGroundTruth(GROUND_TRUTH_PATH, BENCHMARK)

    const { server, baseUrl } = await startPhase9HoldoutServer()
    try {
      // The same exploration steps the deterministic smoke suite verifies, re-run here so the
      // matrix is always scored on a fresh pass.
      const discoveredDefectsByApp: Record<string, DiscoveredDefect[]> = {
        "enterprise-inventory-portal": await exploreEnterpriseInventoryPortal(baseUrl),
        "saas-team-management": await exploreSaasTeamManagement(baseUrl),
        "global-airways-booking": await exploreGlobalAirwaysBooking(baseUrl),
        "healthy-control-portal": await exploreHealthyControl(baseUrl),
      }

      // Each application's labels live in its `defects` list; the parser fails loudly if the
      // authored file does not have that shape rather than scoring a guess.
      const groundTruthApps = parseGroundTruthApps(readFileSync(GROUND_TRUTH_PATH, "utf-8"), BENCHMARK, "defects")
      const scores = scoreDefectDetection(groundTruthApps, discoveredDefectsByApp)
      console.log(`\n${formatScoreMatrix("PHASE 9 HOLDOUT GENERALIZATION BENCHMARK CONFUSION MATRIX", scores)}\n`)

      // The bar is a perfect matrix: every labeled defect found exactly once, nothing else
      // reported on any app, including the healthy control.
      expect(scores.supported).toBe(true)
      expect(scores.totalGroundTruthDefects).toBe(9)
      expect(scores.truePositives).toBe(9)
      expect(scores.falsePositives).toBe(0)
      expect(scores.falseNegatives).toBe(0)
      expect(scores.unscoredFindings).toBe(0)
      expect(scores.precision).toBe(1.0)
      expect(scores.recall).toBe(1.0)
      expect(scores.f1).toBe(1.0)
    } finally {
      await new Promise<void>(res => server.close(() => res()))
    }
  }, 120_000) // four explorations plus scoring: the same 30s per app the smoke suite allows
})
