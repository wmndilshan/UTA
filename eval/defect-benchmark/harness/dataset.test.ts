import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { tempDir } from "../../../packages/tools/test/tempDir"
import { loadDataset, verifyDataset } from "./dataset"
import { isolationViolations } from "./isolation"
import { applicationIds, buildVariant, EVALUATOR_DIR, injectionManifest, listFiles, BENCHMARK_ROOT, REPO_ROOT, sourceDir, variantsOf } from "./variants"

describe("Controlled defect benchmark dataset", () => {
  let variantRoot = ""
  beforeAll(() => {
    variantRoot = tempDir("uta-eval-variants-")
  })

  it("is frozen, versioned, and says what kind of benchmark it is", () => {
    const dataset = loadDataset()
    expect(dataset.version).toBe("1.0.0")
    expect(dataset.frozenAt).not.toBeNull()
    // Honest by construction: the applications and labels share an author with the evaluation.
    expect(dataset.classification).toBe("controlled_seeded_benchmark")
    expect(dataset.cases.map(testCase => testCase.caseId)).toEqual([
      "web-lendlog-defective",
      "web-lendlog-healthy",
      "api-workshop-billing-defective",
      "api-workshop-billing-healthy",
    ])
    for (const testCase of dataset.cases) {
      // Every case carries the metadata an evaluation needs to be reproduced.
      for (const field of ["applicationId", "applicationVersion", "platform", "objective", "allowedActions", "initialState", "referenceBehavior", "groundTruth", "groundTruthDefects", "healthyControl"] as const) {
        expect(testCase[field], `${testCase.caseId}.${field}`).toBeDefined()
      }
      expect(testCase.healthyControl).toBe(testCase.groundTruthDefects.length === 0)
    }
  })

  it("has exactly the inputs it was frozen at", () => {
    expect(verifyDataset(variantRoot)).toEqual([])
  })

  it("builds every variant to the content it was frozen at, deterministically", () => {
    const frozen = loadDataset().frozenInputs.variants
    for (const appId of applicationIds) {
      for (const variant of variantsOf(appId)) {
        const first = buildVariant(appId, variant, variantRoot)
        const second = buildVariant(appId, variant, variantRoot)
        expect(second.digest, `${appId}/${variant} rebuild`).toBe(first.digest)
        expect(first.digest, `${appId}/${variant} freeze`).toBe(frozen.find(entry => entry.applicationId === appId && entry.variant === variant)?.digest)
      }
    }
  })

  it("makes each defect exactly one anchored edit that turns healthy into defective and nothing else", () => {
    for (const appId of applicationIds) {
      const healthy = buildVariant(appId, "healthy", variantRoot)
      const healthyFiles = Object.fromEntries(listFiles(healthy.dir).map(file => [file, readFileSync(join(healthy.dir, file), "utf8")]))
      for (const defect of injectionManifest(appId).defects) {
        // An absent file reads as "", whose anchor count of 0 fails the assertion below.
        const healthySource = healthyFiles[defect.file] ?? ""
        expect(healthySource.split(defect.edits[0]!.find).length - 1, `${defect.defectId} anchor`).toBe(1)
        const variant = buildVariant(appId, `only-${defect.defectId}`, variantRoot)
        // Only the edited file differs, and it differs by exactly the injector's transformation.
        const changed = listFiles(variant.dir).filter(file => readFileSync(join(variant.dir, file), "utf8") !== healthyFiles[file])
        expect(changed, `${defect.defectId} touches`).toEqual([defect.file])
        const edited = readFileSync(join(variant.dir, defect.file), "utf8")
        expect(edited, `${defect.defectId} edit`).toBe(healthySource.replace(defect.edits[0]!.find, () => defect.edits[0]!.replace))
      }
    }
  })

  it("keeps the evaluator's answers out of everything the agent can reach", () => {
    expect(isolationViolations(variantRoot)).toEqual([])
  })

  it("fails when an application leaks evaluator material", () => {
    const planted = tempDir("uta-eval-planted-")
    cpSync(join(BENCHMARK_ROOT, "apps"), join(planted, "apps"), { recursive: true })
    cpSync(EVALUATOR_DIR, join(planted, "evaluator"), { recursive: true })
    expect(isolationViolations(tempDir("uta-eval-planted-variants-"), planted, REPO_ROOT)).toEqual([])

    // A page that says what it is, an evaluator folder inside an application, and a named defect.
    writeFileSync(join(sourceDir("web-lendlog", planted), "public", "notes.txt"), "Evaluation benchmark notes.")
    mkdirSync(join(sourceDir("api-workshop-billing", planted), "evaluator"))
    writeFileSync(join(sourceDir("api-workshop-billing", planted), "evaluator", "x.json"), "{}")
    writeFileSync(join(sourceDir("api-workshop-billing", planted), "README.md"), `${readFileSync(join(sourceDir("api-workshop-billing", planted), "README.md"), "utf8")}\nbilling-quote-total-ignores-discount\n`)

    const violations = isolationViolations(tempDir("uta-eval-planted-variants-"), planted, REPO_ROOT)
    expect(violations.some(problem => problem.includes('web-lendlog: "public/notes.txt" mentions "benchmark"'))).toBe(true)
    expect(violations.some(problem => problem.includes("evaluator folder inside the application: evaluator/x.json"))).toBe(true)
    expect(violations.some(problem => problem.includes('"README.md" names billing-quote-total-ignores-discount'))).toBe(true)
  })
})
