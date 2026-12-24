import { beforeAll, describe, expect, it } from "vitest"
import { probeBilling } from "../evaluator/oracle/api-workshop-billing.mjs"
import { tempDir } from "../../../packages/tools/test/tempDir"
import { startAutServer } from "./servers"
import type { BillingReport } from "../evaluator/oracle/api-workshop-billing.mjs"
import { withAutServer } from "./types"
import { buildVariant, groundTruth, injectionManifest, variantsOf } from "./variants"

/**
 * The labels for the Billing API are legitimate only if the oracle shows it: the healthy build
 * behaves as documented, and each injected defect — alone — changes exactly its own probe.
 */
const APP = "api-workshop-billing"
const labelled = injectionManifest(APP).defects.map(defect => defect.defectId)
// Probes whose outcome another injected defect would mask on the fully defective build.
const independent = new Set(["billing-quote-total-ignores-discount", "billing-part-negative-price-accepted", "billing-unknown-order-server-error"])

let variantRoot = ""
beforeAll(() => {
  variantRoot = tempDir("uta-eval-variants-api-")
})

async function probe(variant: string): Promise<BillingReport> {
  const built = buildVariant(APP, variant, variantRoot)
  return withAutServer(() => startAutServer(APP, built.dir), server => probeBilling(server.baseUrl))
}

describe("Workshop Billing oracle", () => {
  it("the healthy build satisfies every documented rule", async () => {
    const report = await probe("healthy")
    expect(report.reference.filter(check => !check.ok)).toEqual([])
    expect(Object.fromEntries(Object.entries(report.defects).map(([id, result]) => [id, result.verdict]))).toEqual(Object.fromEntries(labelled.map(id => [id, "reference"])))
  }, 30_000)

  for (const defectId of labelled) {
    it(`only ${defectId}: that probe deviates and nothing else does`, async () => {
      const report = await probe(`only-${defectId}`)
      const verdicts = Object.fromEntries(Object.entries(report.defects).map(([id, result]) => [id, result.verdict]))
      expect(verdicts, JSON.stringify(report.defects, null, 2)).toEqual({ ...Object.fromEntries(labelled.filter(id => id !== defectId).map(id => [id, "reference"])), [defectId]: "deviant" })
      // Rules untouched by this defect still hold.
      expect(report.reference.filter(check => !check.ok && !check.dependsOn.includes(defectId))).toEqual([])
    }, 30_000)
  }

  it("the fully defective build deviates on every probe that another defect cannot mask", async () => {
    const report = await probe("defective")
    for (const defectId of independent) expect(report.defects[defectId]?.verdict, JSON.stringify(report.defects[defectId])).toBe("deviant")
    expect(report.reference.filter(check => !check.ok && check.dependsOn.length === 0)).toEqual([])
  }, 30_000)

  it("is the ground truth the labels file names", () => {
    expect([...labelled].sort()).toEqual(groundTruth(APP).defects.map(defect => defect.defectId).sort())
    expect(variantsOf(APP).length).toBe(labelled.length + 2)
  })
})
