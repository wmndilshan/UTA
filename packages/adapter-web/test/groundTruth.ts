import { existsSync } from "node:fs"
import type { ScoredApp } from "./defectScorer"

/**
 * A ground-truth benchmark never runs against a stand-in and never skips: when the
 * authored ground truth is missing, the test fails with this blocker instead.
 */
export function requireGroundTruth(path: string, benchmark: string): void {
  if (existsSync(path)) return
  throw new Error(
    `[BLOCKED] ground truth not found: ${path}\n` +
      `The ${benchmark} can only be scored against the authored ground truth. Restore the file to run it. ` +
      "This benchmark is not part of pnpm check.",
  )
}

function unreadable(benchmark: string, detail: string): never {
  throw new Error(`[BLOCKED] ${benchmark}: the ground truth cannot be read — ${detail}`)
}

/**
 * Parses an authored ground-truth file into the scorer's shape.
 *
 * The file is data the benchmark cannot repair, so anything not understood is an error,
 * never a default: an application read as defect-free would turn every real finding on it
 * into a false positive, and a label that quietly went missing would look like a miss by
 * the agent.
 *
 * `defectsField` names each application's list of defects. A defect may omit `defectId`,
 * which is only a match key; its `kind` is the label and is required.
 */
export function parseGroundTruthApps(raw: string, benchmark: string, defectsField: string): ScoredApp[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    unreadable(benchmark, `not valid JSON (${error instanceof Error ? error.message : String(error)})`)
  }

  const applications = (parsed as { applications?: unknown } | null)?.applications
  if (!Array.isArray(applications)) unreadable(benchmark, "expected a top-level `applications` array")

  return applications.map((entry, appIndex) => {
    const application = entry as (Record<string, unknown> & { appId?: unknown }) | null
    const appId = application?.appId
    if (typeof appId !== "string" || appId.trim() === "") {
      unreadable(benchmark, `application #${appIndex + 1} has no appId`)
    }
    const defects = application?.[defectsField]
    if (!Array.isArray(defects)) {
      unreadable(benchmark, `application "${appId}" has no \`${defectsField}\` array (use [] for a healthy control)`)
    }
    return {
      appId,
      seededDefects: defects.map((defect, defectIndex) => {
        const label = defect as { defectId?: unknown; kind?: unknown } | null
        if (typeof label?.kind !== "string" || label.kind.trim() === "") {
          unreadable(benchmark, `defect #${defectIndex + 1} of application "${appId}" has no kind`)
        }
        return {
          defectId: typeof label.defectId === "string" ? label.defectId : `${appId}#${defectIndex}`,
          kind: label.kind,
        }
      }),
    }
  })
}
