import { createRequire } from "node:module"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { lendLogDefectProbes, lendLogReferenceChecks } from "../evaluator/oracle/web-lendlog.mjs"
import type { ChromiumLauncher, LendLogDefectProbe, LendLogReferenceCheck, ProbeResult } from "../evaluator/oracle/web-lendlog.mjs"
import { tempDir } from "../../../packages/tools/test/tempDir"
import { BENCHMARK_ROOT, buildVariant, groundTruth, injectionManifest } from "./variants"
import { startAutServer } from "./servers"
import { withAutServer } from "./types"

/**
 * The labels for LendLog are legitimate only if the oracle shows it in a real browser: the
 * healthy build behaves as documented, and the defective build deviates on every labelled rule.
 * Each probe gets its own freshly seeded server.
 */
const APP = "web-lendlog"
const REPO_ROOT = join(BENCHMARK_ROOT, "..", "..")
const labelled = injectionManifest(APP).defects.map(defect => defect.defectId)
const probes: LendLogDefectProbe[] = lendLogDefectProbes()
const checks: LendLogReferenceCheck[] = lendLogReferenceChecks()

// Playwright is a dependency of the web adapter; borrow its browser rather than adding one here.
const chromium: ChromiumLauncher = createRequire(join(REPO_ROOT, "packages/adapter-web/package.json"))("playwright").chromium

let variantRoot = ""
beforeAll(() => {
  variantRoot = tempDir("uta-eval-variants-web-")
})

async function runProbe(variant: string, probe: LendLogDefectProbe): Promise<ProbeResult> {
  const built = buildVariant(APP, variant, variantRoot)
  return withAutServer(() => startAutServer(APP, built.dir), server => probe.run({ baseUrl: server.baseUrl, chromium }))
}

async function runChecks(variant: string): Promise<{ id: string; dependsOn: string[]; ok: boolean }[]> {
  const built = buildVariant(APP, variant, variantRoot)
  return withAutServer(() => startAutServer(APP, built.dir), async server => {
    const results = []
    for (const check of checks) {
      try {
        results.push({ id: check.id, dependsOn: check.dependsOn, ok: await check.run(server.baseUrl) })
      } catch (error) {
        results.push({ id: check.id, dependsOn: check.dependsOn, ok: false, error: String(error) })
      }
    }
    return results
  })
}

describe("LendLog oracle", () => {
  it("has one probe per labelled defect", () => {
    expect(probes.map(probe => probe.defectId).sort()).toEqual([...labelled].sort())
    expect([...labelled].sort()).toEqual(groundTruth(APP).defects.map(defect => defect.defectId).sort())
  })

  for (const variant of ["healthy", "defective"] as const) {
    it(`the ${variant} build's published rules hold wherever no defect touches them`, async () => {
      const results = await runChecks(variant)
      const broken = results.filter(check => !check.ok && (variant === "healthy" || check.dependsOn.length === 0))
      expect(broken).toEqual([])
    }, 30_000)

    for (const probe of probes) {
      const expected = variant === "healthy" ? "reference" : "deviant"
      it(`the ${variant} build: ${probe.defectId} reads ${expected}`, async () => {
        expect(await runProbe(variant, probe)).toMatchObject({ verdict: expected })
      }, 30_000)
    }
  }
})
