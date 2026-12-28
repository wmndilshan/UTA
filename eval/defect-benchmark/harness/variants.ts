/**
 * Builds evaluation variants of a controlled application.
 *
 * `eval/defect-benchmark/apps/<appId>` holds the healthy sources. A variant is a copy of them with the
 * edits of selected defects applied — exactly as recorded in the evaluator's injection
 * manifest, each anchor required to occur exactly once — so a defect's identity is its edit.
 */
import { createHash } from "node:crypto"
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const BENCHMARK_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
export const REPO_ROOT = resolve(BENCHMARK_ROOT, "..", "..")
export const DATASET_FILE = join(BENCHMARK_ROOT, "dataset.json")
export const EVALUATOR_DIR = join(BENCHMARK_ROOT, "evaluator")

export interface InjectionEdit {
  find: string
  replace: string
}

export interface InjectionDefect {
  defectId: string
  file: string
  edits: InjectionEdit[]
}

export interface InjectionManifest {
  applicationId: string
  defects: InjectionDefect[]
}

export interface LabelledDefect {
  defectId: string
  label: string
  category: string
  rule: string
  kind: string
  aliases?: string[]
  location: { page?: string; urlPattern?: string; anyOfText?: string[]; route?: string }
  reference: string
  actual: string
}

export interface GroundTruth {
  applicationId: string
  applicationVersion: string
  platform: string
  spec: string
  defects: LabelledDefect[]
}

export const applicationIds = ["web-lendlog", "api-workshop-billing"] as const
export type ApplicationId = (typeof applicationIds)[number]

/** `root` is `eval/defect-benchmark` (overridable so the guards can be exercised on a planted violation). */
export const sourceDir = (appId: string, root: string = BENCHMARK_ROOT): string => join(root, "apps", appId)
export const injectionFile = (appId: string, root: string = BENCHMARK_ROOT): string => join(root, "evaluator", "injection", `${appId}.json`)
export const labelsFile = (appId: string, root: string = BENCHMARK_ROOT): string => join(root, "evaluator", "labels", `${appId}.json`)

export function injectionManifest(appId: string, root: string = BENCHMARK_ROOT): InjectionManifest {
  return JSON.parse(readFileSync(injectionFile(appId, root), "utf8")) as InjectionManifest
}

export function groundTruth(appId: string, root: string = BENCHMARK_ROOT): GroundTruth {
  return JSON.parse(readFileSync(labelsFile(appId, root), "utf8")) as GroundTruth
}

/** Every regular file under `root`, as sorted POSIX-style relative paths. Skips data directories and dotfiles. */
export function listFiles(root: string, dir: string = root, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "data" || entry.name === "node_modules") continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) listFiles(root, full, out)
    // Forward slashes keep tree digests and manifest paths identical on every host.
    else out.push(relative(root, full).replace(/\\/g, "/"))
  }
  return out.sort()
}

/** One digest over the content and paths of every file under `root`. */
export function treeDigest(root: string): string {
  const hash = createHash("sha256")
  for (const file of listFiles(root)) {
    hash.update(`${file}\n`)
    hash.update(createHash("sha256").update(readFileSync(join(root, file))).digest("hex"))
    hash.update("\n")
  }
  return hash.digest("hex")
}

export const sha256File = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex")

/** The defects a variant name stands for: `healthy`, `defective`, or `only-<defectId>`. */
export function variantDefectIds(appId: string, variant: string, root: string = BENCHMARK_ROOT): string[] {
  const known = injectionManifest(appId, root).defects.map(defect => defect.defectId)
  if (variant === "healthy") return []
  if (variant === "defective") return known
  if (variant.startsWith("only-") && known.includes(variant.slice("only-".length))) return [variant.slice("only-".length)]
  throw new Error(`unknown variant "${variant}" for ${appId}`)
}

function applyEdits(target: string, appId: string, defectIds: string[], root: string): void {
  for (const defect of injectionManifest(appId, root).defects) {
    if (!defectIds.includes(defect.defectId)) continue
    for (const edit of defect.edits) {
      const path = join(target, defect.file)
      const source = readFileSync(path, "utf8")
      const occurrences = source.split(edit.find).length - 1
      if (occurrences !== 1) {
        throw new Error(`${appId} ${defect.defectId}: anchor found ${occurrences} times (expected exactly 1) in ${defect.file}`)
      }
      writeFileSync(path, source.replace(edit.find, () => edit.replace))
    }
  }
}

/**
 * Materializes `variant` of `appId` under `targetRoot/<appId>/<variant>` and returns it.
 * Rebuilding over an existing directory yields byte-identical content.
 */
export function buildVariant(appId: string, variant: string, targetRoot: string, root: string = BENCHMARK_ROOT): { dir: string; defectIds: string[]; digest: string } {
  const defectIds = variantDefectIds(appId, variant, root)
  const dir = join(targetRoot, appId, variant)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dirname(dir), { recursive: true })
  cpSync(sourceDir(appId, root), dir, { recursive: true })
  applyEdits(dir, appId, defectIds, root)
  return { dir, defectIds, digest: treeDigest(dir) }
}

export const variantsOf = (appId: string, root: string = BENCHMARK_ROOT): string[] => ["healthy", "defective", ...injectionManifest(appId, root).defects.map(defect => `only-${defect.defectId}`)]
