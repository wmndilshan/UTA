/**
 * The dataset manifest (`eval/defect-benchmark/dataset.json`): what is evaluated, how, and a freeze of
 * every input so a label, an application source or an oracle cannot change after results exist
 * without `verifyDataset()` saying so.
 */
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { applicationIds, buildVariant, DATASET_FILE, EVALUATOR_DIR, listFiles, BENCHMARK_ROOT, sha256File, variantsOf } from "./variants"

export interface EvaluationCase {
  caseId: string
  applicationId: string
  applicationVersion: string
  platform: "web" | "api"
  variant: string
  objective: string
  allowedActions: string[]
  initialState: string
  referenceBehavior: string
  groundTruth: string
  groundTruthDefects: string[]
  healthyControl: boolean
}

export interface FrozenFile {
  path: string
  sha256: string
}

export interface FrozenVariant {
  applicationId: string
  variant: string
  defectIds: string[]
  digest: string
}

export interface Refreeze {
  previousFrozenAt: string
  refrozenAt: string
  reason: string
  changed: string[]
}

export interface DatasetManifest {
  datasetId: string
  version: string
  frozenAt: string | null
  /** Every re-freeze, with why. A label must never change to fit a result; this makes trying it visible. */
  refreezes?: Refreeze[]
  classification: string
  cases: EvaluationCase[]
  evaluationRules: Record<string, string>
  frozenInputs: { files: FrozenFile[]; variants: FrozenVariant[] }
}

export function loadDataset(): DatasetManifest {
  return JSON.parse(readFileSync(DATASET_FILE, "utf8")) as DatasetManifest
}

/** Every input whose change would alter the evaluation: application sources, labels, manifests, specs, oracles. */
export function collectFreezeInputs(variantRoot: string): DatasetManifest["frozenInputs"] {
  const files = [
    ...applicationIds.flatMap(appId => listFiles(join(BENCHMARK_ROOT, "apps", appId)).map(file => join("apps", appId, file))),
    ...listFiles(EVALUATOR_DIR).map(file => join("evaluator", file)),
  ]
  const variants = applicationIds.flatMap(appId =>
    variantsOf(appId).map(variant => {
      const built = buildVariant(appId, variant, variantRoot)
      return { applicationId: appId, variant, defectIds: built.defectIds, digest: built.digest }
    }),
  )
  return {
    files: files.map(path => ({ path: relative(BENCHMARK_ROOT, path).split("\\").join("/"), sha256: sha256File(join(BENCHMARK_ROOT, path)) })),
    variants,
  }
}

/** Records the current inputs in the manifest. Run once, before any evaluation, and never to accommodate a result. */
export function freezeDataset(variantRoot: string, now = new Date()): DatasetManifest {
  const dataset = loadDataset()
  if (dataset.frozenAt) throw new Error(`dataset was already frozen at ${dataset.frozenAt}; refusing to refreeze`)
  dataset.frozenAt = now.toISOString()
  dataset.frozenInputs = collectFreezeInputs(variantRoot)
  writeFileSync(DATASET_FILE, `${JSON.stringify(dataset, null, 2)}\n`)
  return dataset
}

/**
 * Re-records the inputs, keeping the history. Legitimate only before any result exists; every
 * trial records `datasetDigest()`, so the scorer can tell results taken under an older freeze.
 */
export function refreezeDataset(variantRoot: string, reason: string, now = new Date()): DatasetManifest {
  const dataset = loadDataset()
  if (!dataset.frozenAt) throw new Error("dataset is not frozen; use freezeDataset")
  const changed = verifyDataset(variantRoot)
  dataset.refreezes = [...(dataset.refreezes ?? []), { previousFrozenAt: dataset.frozenAt, refrozenAt: now.toISOString(), reason, changed }]
  dataset.frozenAt = now.toISOString()
  dataset.frozenInputs = collectFreezeInputs(variantRoot)
  writeFileSync(DATASET_FILE, `${JSON.stringify(dataset, null, 2)}\n`)
  return dataset
}

/** Identifies the exact inputs (files and buildable variants) a run was evaluated against. */
export function datasetDigest(dataset: DatasetManifest = loadDataset()): string {
  return createHash("sha256").update(JSON.stringify({ files: dataset.frozenInputs.files, variants: dataset.frozenInputs.variants })).digest("hex")
}

/** Differences between the manifest's freeze and what is on disk. Empty means the inputs are exactly the frozen ones. */
export function verifyDataset(variantRoot: string): string[] {
  const frozen = loadDataset().frozenInputs
  if (!frozen?.files?.length) return ["dataset is not frozen"]
  const current = collectFreezeInputs(variantRoot)
  const problems: string[] = []
  const now = new Map(current.files.map(file => [file.path, file.sha256]))
  for (const file of frozen.files) {
    if (!now.has(file.path)) problems.push(`frozen input is missing: ${file.path}`)
    else if (now.get(file.path) !== file.sha256) problems.push(`frozen input has changed: ${file.path}`)
  }
  for (const file of current.files) if (!frozen.files.some(frozenFile => frozenFile.path === file.path)) problems.push(`input added after the freeze: ${file.path}`)
  const variants = new Map(current.variants.map(variant => [`${variant.applicationId}/${variant.variant}`, variant.digest]))
  for (const variant of frozen.variants) {
    const digest = variants.get(`${variant.applicationId}/${variant.variant}`)
    if (digest === undefined) problems.push(`frozen variant cannot be built: ${variant.applicationId}/${variant.variant}`)
    else if (digest !== variant.digest) problems.push(`variant no longer builds to the frozen content: ${variant.applicationId}/${variant.variant}`)
  }
  return problems
}
