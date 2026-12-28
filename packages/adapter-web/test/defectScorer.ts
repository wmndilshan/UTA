/**
 * Defect-level scoring of predicted findings against independent ground truth.
 *
 * Used by the ground-truth benchmarks (seededGroundTruth and holdoutGroundTruth.benchmark.test.ts) and by the
 * Controlled defect benchmark harness. The scorer never fabricates labels: it only compares findings
 * the agent produced against the labels an authored ground-truth file provides. Ground truth
 * is read only after discovery has finished and never reaches the discovery or driver path
 * (groundTruthIsolation.test.ts).
 *
 * Identity of a prediction (see eval/defect-benchmark/dataset.json evaluationRules):
 * - Class: the prediction's kind equals the label's kind or one of its aliases, or the one
 *   lenient rule applies (a `filter_inaccuracy` prediction may stand for a label whose kind
 *   contains `inaccuracy`).
 * - Location: when the label constrains one, the prediction must satisfy it (a web
 *   `urlPattern` plus optional `anyOfText` terms, or an api request line where numeric path
 *   segments read as `:id`). A right-class prediction that fails the location constraint is
 *   NOT a true positive; it is itemized as a false positive with its reason.
 *
 * Accounting, per app. A ground-truth app with zero seeded defects is a healthy control.
 *
 * - True positive: a finding paired one-to-one with a ground-truth defect no other finding is
 *   paired with. The pairing is a maximum matching, so TP is the largest number of distinct
 *   labeled defects the findings can cover, whatever order they are listed in.
 * - Every other finding is a false positive, itemized by cause:
 *   - `duplicates`: reports a ground-truth defect another finding was already credited for.
 *   - `unmatchedPredictions`: matches no ground-truth defect of its app (including right
 *     kind at the wrong location).
 *   - `healthyControlFindings`: any finding on a healthy control.
 * - A ground-truth defect no finding is paired with is a false negative.
 *
 * Findings on an app the ground truth does not label can be neither true nor false positive.
 * They are counted as `unscoredFindings`, and precision and F1 are withheld while any exist.
 *
 * Precision, recall and F1 are computed only when the evaluation data supports them and are
 * `null` otherwise: unavailable scoring is never rendered as 100%.
 */

export interface ScoredPrediction {
  kind: string
  /** Web: the page URL or activity; API: "METHOD /path" as requested. */
  location?: string
  targetLabel?: string
  title?: string
  description?: string
  context?: string
}

export interface ScoredGroundTruthDefect {
  defectId: string
  kind: string
  aliases?: string[]
  location?: {
    /** Web: pattern tested against the prediction's location (e.g. "#/loans$"). */
    urlPattern?: string
    /** Web: at least one term must appear in the prediction's identifying text. */
    anyOfText?: string[]
    /** API: "METHOD /path"; numeric path segments in a prediction read as `:id`. */
    route?: string
  }
  /** Reference behaviour (for description annotation only — never for identity). */
  reference?: string
  actual?: string
}

export interface ScoredApp {
  appId: string
  seededDefects: ScoredGroundTruthDefect[]
}

export type PredictionOutcome = "true_positive" | "false_positive" | "unscored"
export type DescriptionOverlap = "full" | "partial" | "none"

export interface PredictionReport {
  appId: string
  /** Position of the finding in its app's prediction list. */
  index: number
  kind: string
  location?: string
  outcome: PredictionOutcome
  /** The ground-truth defect involved: matched, repeated, or the one whose location failed. */
  defectId?: string
  /** Why a false positive or unscored finding is not a true positive. */
  reason?: string
  /** Word overlap with the label's reference/actual text. Annotation only, never identity. */
  description: DescriptionOverlap
}

export interface DetectionScores {
  truePositives: number
  /** Every finding that credited no additional ground-truth defect: the three lines below. */
  falsePositives: number
  falseNegatives: number
  /** False positives reporting a ground-truth defect another finding was already credited for. */
  duplicates: number
  /** False positives on labeled apps that match no ground-truth defect. */
  unmatchedPredictions: number
  /** False positives on healthy controls. */
  healthyControlFindings: number
  totalGroundTruthDefects: number
  /** Findings on apps absent from the ground truth: neither true nor false positive. */
  unscoredFindings: number
  unscoredApps: string[]
  precision: number | null
  recall: number | null
  f1: number | null
  /** true only when precision, recall and f1 are all computed. */
  supported: boolean
  /** Every prediction, with what became of it and why. */
  matches: PredictionReport[]
  /** False positives rejected on identity: right kind, failing location (or none given). */
  rejected: PredictionReport[]
}

/** Exact kind or alias, plus the benchmark's one lenient rule. */
export function classMatches(predictionKind: string, label: Pick<ScoredGroundTruthDefect, "kind" | "aliases">): boolean {
  return predictionKind === label.kind ||
    (label.aliases?.includes(predictionKind) ?? false) ||
    (predictionKind === "filter_inaccuracy" && label.kind.includes("inaccuracy"))
}

/**
 * "GET /api/orders/o999999" → "GET /api/orders/:id" so stored ids never decide identity. A
 * segment is an id when it is numeric or a short prefix followed by digits (p1, o3, c999999);
 * ordinary path words without digits are left alone.
 */
export function normalizeApiLocation(location: string): string {
  const [method = "", ...path] = location.trim().split(/\s+/)
  const segments = path
    .join(" ")
    .replace(/\/+$/, "")
    .split("/")
    .map(segment => (/^\d+$/.test(segment) || /^[a-z]+\d+$/i.test(segment) ? ":id" : segment))
  return `${method.toUpperCase()} ${segments.join("/")}`.trim()
}

function locationEvidence(prediction: ScoredPrediction): string {
  return [prediction.targetLabel, prediction.title, prediction.description, prediction.context, prediction.location]
    .filter(text => typeof text === "string")
    .join(" ")
    .toLowerCase()
}

/** Why the prediction fails the label's location constraint, or undefined when it satisfies it. */
function locationFailure(prediction: ScoredPrediction, label: ScoredGroundTruthDefect): string | undefined {
  const constraints = label.location
  if (!constraints) return undefined
  const where = prediction.location
  if (constraints.route !== undefined) {
    if (where === undefined) return `no request line given (expected ${constraints.route})`
    if (normalizeApiLocation(where) !== normalizeApiLocation(constraints.route)) {
      return `request line ${where} is not ${constraints.route}`
    }
    return undefined
  }
  if (where === undefined) return "no location given"
  if (constraints.urlPattern !== undefined && !new RegExp(constraints.urlPattern).test(where)) {
    return `location ${where} does not match /${constraints.urlPattern}/`
  }
  if (constraints.anyOfText !== undefined) {
    const evidence = locationEvidence(prediction)
    if (!constraints.anyOfText.some(term => evidence.includes(term.toLowerCase()))) {
      return `none of [${constraints.anyOfText.join(", ")}] found in the finding's text`
    }
  }
  return undefined
}

/** Identity of a prediction against one label: class and location, with the failure reason. */
export function matchesLabel(prediction: ScoredPrediction, label: ScoredGroundTruthDefect): { ok: boolean; reason?: string } {
  if (!classMatches(prediction.kind, label)) return { ok: false, reason: "kind" }
  const locationReason = locationFailure(prediction, label)
  if (locationReason) return { ok: false, reason: locationReason }
  return { ok: true }
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "for", "from", "had", "has", "have",
  "in", "is", "it", "its", "of", "on", "or", "so", "than", "that", "the", "their", "them", "then", "there",
  "these", "they", "this", "to", "was", "were", "which", "with", "without", "you", "your",
])

function wordsOf(text: string | undefined): Set<string> {
  return new Set((text ?? "").toLowerCase().split(/[^a-z0-9$%.]+/).filter(word => word.length > 1 && !STOP_WORDS.has(word)))
}

/**
 * How much of the label's expected behaviour the prediction's own text repeats. Annotation
 * only: it never changes identity, and `none` is still a true positive when identity holds.
 */
export function describeOverlap(prediction: ScoredPrediction, label: ScoredGroundTruthDefect): DescriptionOverlap {
  const found = wordsOf([prediction.title, prediction.description, prediction.targetLabel].join(" "))
  const expected = wordsOf([label.reference, label.actual].join(" "))
  if (found.size === 0 || expected.size === 0) return "none"
  const overlap = [...expected].filter(word => found.has(word)).length
  const jaccard = overlap / (found.size + expected.size - overlap)
  return jaccard >= 0.35 ? "full" : jaccard >= 0.1 ? "partial" : "none"
}

/**
 * Kuhn's algorithm: pairs each finding with at most one ground-truth defect and each defect
 * with at most one finding, as many pairs as possible. Returns the paired findings' indices.
 */
function pairedFindings(defects: ScoredGroundTruthDefect[], findings: ScoredPrediction[]): Set<number> {
  const findingOfDefect = new Map<string, number>()

  const place = (finding: number, visited: Set<string>): boolean => {
    for (const defect of defects) {
      if (visited.has(defect.defectId) || !matchesLabel(findings[finding]!, defect).ok) continue
      visited.add(defect.defectId)
      const holder = findingOfDefect.get(defect.defectId)
      if (holder === undefined || place(holder, visited)) {
        findingOfDefect.set(defect.defectId, finding)
        return true
      }
    }
    return false
  }

  for (const finding of findings.keys()) place(finding, new Set())
  return new Set(findingOfDefect.values())
}

/**
 * Ground truth is authored data the scorer cannot repair, so a label it could not match is an
 * error rather than a silent miss: an empty `kind` would otherwise show up as a defect the
 * agent failed to find.
 */
function labeledAppIds(apps: ScoredApp[]): Set<string> {
  if (!Array.isArray(apps)) {
    throw new Error("[BLOCKED] defect scoring needs authored ground truth, but no ground-truth apps were given")
  }
  const ids = new Set<string>()
  for (const app of apps as (ScoredApp | undefined)[]) {
    if (!app || typeof app.appId !== "string" || app.appId.trim() === "") {
      throw new Error("ground truth: an application entry has no appId")
    }
    if (ids.has(app.appId)) {
      throw new Error(`ground truth: application "${app.appId}" is listed more than once`)
    }
    if (!Array.isArray(app.seededDefects)) {
      throw new Error(`ground truth: application "${app.appId}" has no seededDefects array (use [] for a healthy control)`)
    }
    const defectIds = new Set<string>()
    for (const defect of app.seededDefects as (ScoredGroundTruthDefect | undefined)[]) {
      const defectId = typeof defect?.defectId === "string" ? defect.defectId : ""
      if (defectId.trim() === "") {
        throw new Error(`ground truth: a defect in application "${app.appId}" has no defectId`)
      }
      if (typeof defect?.kind !== "string" || defect.kind.trim() === "") {
        throw new Error(`ground truth: defect "${defectId}" in application "${app.appId}" has no kind`)
      }
      if (defect.location !== undefined && (typeof defect.location !== "object" || defect.location === null)) {
        throw new Error(`ground truth: defect "${defectId}" in application "${app.appId}" has a malformed location`)
      }
      if (defectIds.has(defectId)) {
        throw new Error(`ground truth: defect "${defectId}" is listed more than once in application "${app.appId}"`)
      }
      defectIds.add(defectId)
    }
    ids.add(app.appId)
  }
  return ids
}

export function scoreDefectDetection(
  apps: ScoredApp[],
  predictionsByApp: Record<string, ScoredPrediction[] | undefined>,
): DetectionScores {
  const labeled = labeledAppIds(apps)
  const findingsByApp: Record<string, ScoredPrediction[] | undefined> = predictionsByApp ?? {}

  let truePositives = 0
  let duplicates = 0
  let unmatchedPredictions = 0
  let healthyControlFindings = 0
  let totalGroundTruthDefects = 0
  const matches: PredictionReport[] = []
  const rejected: PredictionReport[] = []

  for (const { appId, seededDefects } of apps) {
    totalGroundTruthDefects += seededDefects.length
    const findings = findingsByApp[appId] ?? []
    if (seededDefects.length === 0) {
      healthyControlFindings += findings.length
      findings.forEach((finding, index) => {
        matches.push({
          appId, index, kind: finding.kind, location: finding.location, outcome: "false_positive",
          reason: "finding on a healthy control (the ground truth labels no defects there)",
          description: "none",
        })
      })
      continue
    }
    const paired = pairedFindings(seededDefects, findings)
    truePositives += paired.size
    findings.forEach((finding, index) => {
      if (paired.has(index)) {
        const defect = seededDefects.find(candidate => matchesLabel(finding, candidate).ok)!
        matches.push({
          appId, index, kind: finding.kind, location: finding.location, outcome: "true_positive",
          defectId: defect.defectId, description: describeOverlap(finding, defect),
        })
        return
      }
      // Not credited. After a maximum matching this has exactly one of three causes: the app
      // has no label of this class at all; every label of this class is already credited by
      // another finding (a repeat); or a matching label is still unpaired, which can only be
      // because the location constraint failed.
      const kindLabels = seededDefects.filter(defect => classMatches(finding.kind, defect))
      if (kindLabels.length === 0) {
        unmatchedPredictions++
        const report: PredictionReport = {
          appId, index, kind: finding.kind, location: finding.location, outcome: "false_positive",
          reason: `no labeled defect of kind ${finding.kind} on this app`, description: "none",
        }
        matches.push(report)
        rejected.push(report)
        return
      }
      const unpairedLabel = kindLabels.find(defect => !pairedCovers(defect, findings, paired))
      if (unpairedLabel) {
        const reason = matchesLabel(finding, unpairedLabel).reason ?? "location constraint failed"
        unmatchedPredictions++
        const report: PredictionReport = {
          appId, index, kind: finding.kind, location: finding.location, outcome: "false_positive",
          defectId: unpairedLabel.defectId, reason, description: describeOverlap(finding, unpairedLabel),
        }
        matches.push(report)
        rejected.push(report)
        return
      }
      const repeatOf = kindLabels[0]!
      duplicates++
      matches.push({
        appId, index, kind: finding.kind, location: finding.location, outcome: "false_positive",
        defectId: repeatOf.defectId, reason: `repeat report of ${repeatOf.defectId}`,
        description: describeOverlap(finding, repeatOf),
      })
    })
  }

  const unscoredApps = Object.keys(findingsByApp).filter(appId => !labeled.has(appId) && (findingsByApp[appId]?.length ?? 0) > 0)
  const unscoredFindings = unscoredApps.reduce((sum, appId) => sum + (findingsByApp[appId]?.length ?? 0), 0)
  for (const appId of unscoredApps) {
    ;(findingsByApp[appId] ?? []).forEach((finding, index) => {
      matches.push({
        appId, index, kind: finding.kind, location: finding.location, outcome: "unscored",
        reason: "the ground truth does not label this application", description: "none",
      })
    })
  }

  const falsePositives = duplicates + unmatchedPredictions + healthyControlFindings
  const falseNegatives = totalGroundTruthDefects - truePositives
  const labeledDefects = totalGroundTruthDefects > 0
  const recall = labeledDefects ? truePositives / totalGroundTruthDefects : null
  const precision = labeledDefects && unscoredFindings === 0 && truePositives + falsePositives > 0
    ? truePositives / (truePositives + falsePositives)
    : null
  const f1 = precision !== null && recall !== null
    ? (precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0)
    : null

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    duplicates,
    unmatchedPredictions,
    healthyControlFindings,
    totalGroundTruthDefects,
    unscoredFindings,
    unscoredApps,
    precision,
    recall,
    f1,
    supported: precision !== null && recall !== null,
    matches,
    rejected,
  }
}

/** Whether some paired finding already credits `defect`. */
function pairedCovers(defect: ScoredGroundTruthDefect, findings: ScoredPrediction[], paired: Set<number>): boolean {
  for (const index of paired) {
    const finding = findings[index]
    if (finding && matchesLabel(finding, defect).ok) return true
  }
  return false
}

/** Renders a score as a percentage, or "n/a" when it is not computable. Never "100%" for null. */
export function formatPercent(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`
}

/** Why each withheld score is withheld. Empty when all three are computed. */
function withheldBecause(scores: DetectionScores): string[] {
  const reasons: string[] = []
  if (scores.totalGroundTruthDefects === 0) reasons.push("the ground truth labels no defects")
  if (scores.unscoredFindings > 0) {
    reasons.push(`${scores.unscoredFindings} findings are on apps the ground truth does not label, so precision and F1 cannot be computed`)
  }
  if (scores.truePositives + scores.falsePositives === 0) reasons.push("no findings on labeled apps, so precision has no denominator")
  return reasons
}

/** The console block a benchmark prints for its run. Withheld scores print as "n/a" with the reason. */
export function formatScoreMatrix(title: string, scores: DetectionScores): string {
  const row = (label: string, value: string | number) => `  ${label.padEnd(40)}: ${value}`
  const unscored = scores.unscoredFindings > 0 ? `${scores.unscoredFindings} (${scores.unscoredApps.join(", ")})` : "0"
  return [
    "=======================================================",
    title,
    row("Ground-Truth Defects (labeled)", scores.totalGroundTruthDefects),
    row("True Positives (matched defects)", scores.truePositives),
    row("False Positives", scores.falsePositives),
    row("    duplicate reports", scores.duplicates),
    row("    unmatched predictions", scores.unmatchedPredictions),
    row("    healthy-control findings", scores.healthyControlFindings),
    row("Unmatched Ground-Truth Defects (FN)", scores.falseNegatives),
    row("Unscored Findings (unlabeled apps)", unscored),
    row("Precision", formatPercent(scores.precision)),
    row("Recall", formatPercent(scores.recall)),
    row("F1-Score", formatPercent(scores.f1)),
    ...withheldBecause(scores).map(reason => row("Withheld", reason)),
    "=======================================================",
  ].join("\n")
}

/** A person-readable line per prediction, for an evaluation report. */
export function formatPredictionReports(scores: DetectionScores): string {
  return scores.matches.map(report => {
    const where = report.location ? ` @ ${report.location}` : ""
    const defect = report.defectId ? ` → ${report.defectId}` : ""
    const why = report.reason ? ` (${report.reason})` : ""
    return `[${report.outcome}] ${report.appId}#${report.index} ${report.kind}${where}${defect} [${report.description}]${why}`
  }).join("\n")
}
