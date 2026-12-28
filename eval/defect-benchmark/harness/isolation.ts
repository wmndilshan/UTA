/**
 * Keeps the evaluator's answers out of everything the agent under test can reach.
 *
 * The labels, the reference specifications, the injection manifests and the oracles live
 * under `eval/defect-benchmark/evaluator/`. The agent is only ever given a built variant of an
 * application (for the web app: only what its server serves). These checks keep that true.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { applicationIds, buildVariant, groundTruth, injectionManifest, listFiles, BENCHMARK_ROOT, sourceDir, variantsOf } from "./variants"

/** Words that would tell a reader of an application that it is an evaluation artefact. */
export const EVALUATOR_ONLY = /\b(?:injected|injection|ground[ _-]?truth|defect[ _-]?id|defectId|evaluator|benchmark)\b/i
const EVALUATOR_FOLDERS = ["evaluator", "labels", "injection", "oracle"]

/** Every production `.ts` file in the `src` directory of each UTA package and app. */
export function productionSources(repoRoot: string): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
      entry.isDirectory() ? walk(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [])
  return ["packages", "apps"].flatMap(group =>
    readdirSync(join(repoRoot, group), { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => join(repoRoot, group, entry.name, "src"))
      .filter(dir => existsSync(dir))
      .flatMap(walk),
  )
}

/** Every isolation violation found; empty means the evaluator's answers are out of reach. */
export function isolationViolations(variantRoot: string, root: string = BENCHMARK_ROOT, repoRoot: string = resolve(root, "..", "..")): string[] {
  const problems: string[] = []
  for (const appId of applicationIds) {
    const labelled = new Set(groundTruth(appId, root).defects.map(defect => defect.defectId))
    const injected = new Set(injectionManifest(appId, root).defects.map(defect => defect.defectId))

    // Labels and injections describe the same defects.
    for (const defectId of labelled) if (!injected.has(defectId)) problems.push(`${appId}: label ${defectId} has no injection`)
    for (const defectId of injected) if (!labelled.has(defectId)) problems.push(`${appId}: injection ${defectId} has no label`)

    // Nothing evaluator-shaped sits inside an application, healthy or built.
    const roots = [sourceDir(appId, root), ...variantsOf(appId, root).map(variant => buildVariant(appId, variant, variantRoot, root).dir)]
    for (const dir of roots) {
      for (const file of listFiles(dir)) {
        if (file.split(/[\\/]/).some(part => EVALUATOR_FOLDERS.includes(part))) problems.push(`${appId}: evaluator folder inside the application: ${file}`)
        const text = readFileSync(join(dir, file), "utf8")
        const token = text.match(EVALUATOR_ONLY)?.[0]
        if (token) problems.push(`${appId}: "${file}" mentions "${token}"`)
        for (const defectId of labelled) if (text.includes(defectId)) problems.push(`${appId}: "${file}" names ${defectId}`)
      }
    }
  }

  // UTA's own code never points at the evaluation.
  for (const path of productionSources(repoRoot)) {
    if (readFileSync(path, "utf8").includes("eval/defect-benchmark")) problems.push(`production source references the evaluation: ${path.slice(repoRoot.length + 1)}`)
  }
  return problems
}
