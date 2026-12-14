import type { NormalizedFailure } from "@uta/tools"
import type { ChangeCandidate, ChangeCausality } from "./types"

/**
 * Rank git changed files against failure evidence without claiming causation lightly.
 */
export function rankChangeCandidates(
  changedFiles: string[],
  failures: NormalizedFailure[],
  options: { impactedRoutes?: string[]; reasons?: string[] } = {},
): ChangeCandidate[] {
  const failureFiles = new Set(
    failures.flatMap(f => [
      ...(f.file ? [f.file] : []),
      ...f.sourceHints.map(h => h.file),
    ].map(normalizePath)),
  )
  const failureTokens = failures.flatMap(f =>
    tokenize(`${f.testName} ${f.assertion ?? ""} ${f.rawExcerpt}`),
  )

  return changedFiles.map(path => {
    const norm = normalizePath(path)
    const related = failures
      .filter(f =>
        (f.file && normalizePath(f.file).includes(basename(norm)))
        || f.sourceHints.some(h => normalizePath(h.file).includes(basename(norm)))
        || tokenize(path).some(t => failureTokens.includes(t)),
      )
      .map(f => f.testName)

    let causality: ChangeCausality = "INSUFFICIENT_EVIDENCE"
    let rationale = "changed during investigation window; no strong stack/test link"

    if (related.length && failureFiles.has(norm)) {
      causality = "STRONG_REGRESSION_CANDIDATE"
      rationale = "changed file appears in failure stack or test file association"
    } else if (related.length) {
      causality = "CORRELATED_CHANGE"
      rationale = "name/token overlap with failing tests"
    } else if (options.impactedRoutes?.length && /\.(ts|js|py)$/.test(path)) {
      causality = "CORRELATED_CHANGE"
      rationale = `code-intel routes impacted: ${options.impactedRoutes.slice(0, 3).join(", ")}`
    } else if (/\.(md|txt|lock|json)$/i.test(path) || /unrelated|noise|readme/i.test(path)) {
      causality = "UNRELATED_CHANGE"
      rationale = "documentation/lockfile/noise path without failure linkage"
    }

    return {
      path,
      causality,
      rationale,
      relatedFailures: [...new Set(related)].slice(0, 10),
    }
  }).sort((a, b) => score(b.causality) - score(a.causality))
}

export function markReproducedRegression(candidates: ChangeCandidate[], path: string): ChangeCandidate[] {
  return candidates.map(c =>
    normalizePath(c.path) === normalizePath(path) || basename(c.path) === basename(path)
      ? { ...c, causality: "REPRODUCED_REGRESSION" as const, rationale: `${c.rationale}; verified fail-after / pass-before` }
      : c,
  )
}

function score(c: ChangeCausality): number {
  switch (c) {
    case "REPRODUCED_REGRESSION": return 5
    case "STRONG_REGRESSION_CANDIDATE": return 4
    case "CORRELATED_CHANGE": return 3
    case "INSUFFICIENT_EVIDENCE": return 2
    case "UNRELATED_CHANGE": return 1
  }
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "")
}

function basename(p: string): string {
  const parts = normalizePath(p).split("/")
  return parts[parts.length - 1] ?? p
}

function tokenize(s: string): string[] {
  return s.toLowerCase().split(/[^a-z0-9_]+/).filter(t => t.length > 3)
}
