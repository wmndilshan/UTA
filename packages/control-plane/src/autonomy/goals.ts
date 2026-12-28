/**
 * Lightweight structured goals and completion predicates for autonomous sessions.
 * Not a heavyweight planner — just measurable subgoals with evidence.
 */

export type GoalKind =
  | "explore"
  | "test_workflow"
  | "find_defects"
  | "inspect_collection"
  | "verify_business_rule"
  | "generate_regression"

export type SubgoalStatus = "PENDING" | "RUNNING" | "COMPLETED" | "PARTIAL" | "BLOCKED" | "FAILED" | "SKIPPED"

export interface Subgoal {
  id: string
  title: string
  kind: GoalKind | "supporting"
  status: SubgoalStatus
  preconditions: string[]
  /** Human-readable progress, e.g. "10/20 detail_verified". */
  progress: string
  /** Numeric progress when applicable. */
  progressCurrent?: number
  progressTarget?: number
  completionPredicate: string
  evidence: string[]
  blockerReason?: string
}

export interface ParsedObjective {
  raw: string
  kinds: GoalKind[]
  /** When inspect_collection is present. */
  collectionTargetCount?: number
  prefersCollectionOnly: boolean
  /**
   * The objective asks that nothing be changed ("read-only", "without modifying"): the session
   * then runs only cases that read, open, navigate, scroll, search or filter.
   */
  readOnly: boolean
  subgoals: Subgoal[]
}

/** An objective that forbids changing the application's data. */
const READ_ONLY_RE = /\bread[- ]only\b|\bwithout (?:changing|modifying|mutating)\b|\bnon[- ]mutating\b|\bno (?:changes|mutations|writes)\b/i

// What a record may be called in an objective.
const RECORD_NOUN = "(?:record|offer|item|card|row|listing|product|entr(?:y|ies)|article|post|order|customer|user|account|contact|message|file|deal|event|ticket)s?"
// An objective about collections names a count of records, a verb done to records, a "detail
// page", or asks to open things and verify "their details" — the noun may come before the verb
// ("offers, open them and verify their details") or be a "collection of offers".
const COLLECTION_RE = new RegExp(
  String.raw`\b(?:inspect|extract|enumerate|scrape|collect|verify)\b.*\b${RECORD_NOUN}\b|\b(?:first|top)?\s*(\d+)\s+${RECORD_NOUN}\b|\bdetail\s+pages?\b|\bgenerate\s+a?\s*csv\b|\b${RECORD_NOUN}\b[^.;]{0,40}?\bcollections?\b|\bcollections?\s+of\s+${RECORD_NOUN}\b|\b(?:open|view|visit|browse|expand)\b[^.;]{0,60}?\b(?:their|its)\s+details?\b|\b(?:open|view|visit|browse|expand)\b[^.;]{0,60}?\b${RECORD_NOUN}\b[^.;]{0,60}?\bdetails?\b`,
  "i",
)

const EXPLORE_RE = /\b(explore|crawl|discover|map)\b/i
// "find bugs", "report any defects you find", "look for defects", "bug hunting"
const DEFECT_RE =
  /\b(?:find|report|detect|hunt(?:ing)?(?:\s+for)?|look\s+for|check\s+for|spot|identify|discover)\b[^.;]{0,40}?\b(?:bugs?|defects?)\b|\b(?:bugs?|defects?)\b[^.;]{0,30}?\b(?:you\s+)?(?:find|found|encounter|notice|see)\b|\bbug\s*hunt(?:ing)?\b/i
// Words that may sit between "test" and what is tested: "test its important workflows",
// "test available read-only search and filtering workflows"
const TESTED_QUALIFIERS =
  "(?:(?:the|this|these|its|their|a|an|all|any|important|critical|key|main|core|major|basic|primary|essential|entire|whole|new|updated|user|business|functional|available|present|existing|supported|visible|safe|read[- ]only|non[- ]destructive|end[- ]to[- ]end|e2e)\\s+)*"
// "test its important workflows", "test the app", "run tests", "exercise the checkout flow"
const WORKFLOW_RE = new RegExp(
  String.raw`\b(?:tests?|testing)\s+${TESTED_QUALIFIERS}(?:workflows?|flows?|features?|functionality|functions?|scenarios?|journeys?|paths?|use\s+cases?|app(?:lication)?s?|sites?|webs?|uis?|pages?|screens?|forms?|crud|logins?|checkouts?|search(?:es|ing)?|filters?|filtering|sorting|validations?|interactions?|behavio(?:u)?r)\b|\brun\s+tests?\b|\bexercise\b|\bcrud\b|\blogins?\b|\bcheckouts?\b|\bforms?\b|\bend[- ]to[- ]end\b|\be2e\b|\buser\s+(?:journeys?|flows?)\b|\bsmoke\s+tests?\b`,
  "i",
)
const REGRESSION_RE = /\b(regression|export\s+playwright|generate\s+test)\b/i
const BUSINESS_RE = /\b(business\s+rule|invariant|persistenc[ey]|cross[- ]view|api\s*(validat|contract|test)|checkout\s*totals?|discount)\b/i
const API_RE = /\b(api\s*(test|validat|contract|endpoint)|http\s*(get|post|put|patch|delete)|cross[- ]?layer)\b/i

function countFromText(text: string): number | undefined {
  const m =
    text.match(new RegExp(String.raw`\b(?:first|top)?\s*(\d+)\s+${RECORD_NOUN}\b`, "i")) ||
    text.match(/\b(\d+)\s+distinct\b/i) ||
    text.match(/\bverify\s+(\d+)\b/i)
  if (!m) return undefined
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? Math.min(n, 500) : undefined
}

function subgoal(
  id: string,
  title: string,
  kind: Subgoal["kind"],
  completionPredicate: string,
  extras: Partial<Subgoal> = {},
): Subgoal {
  return {
    id,
    title,
    kind,
    status: "PENDING",
    preconditions: extras.preconditions ?? [],
    progress: extras.progress ?? "0",
    progressCurrent: extras.progressCurrent,
    progressTarget: extras.progressTarget,
    completionPredicate,
    evidence: extras.evidence ?? [],
    blockerReason: extras.blockerReason,
  }
}

/**
 * Derive goal kinds and initial subgoals from a natural-language objective.
 * When objective is empty/undefined, defaults to explore + test_workflow + find_defects.
 */
export function parseObjective(objective?: string): ParsedObjective {
  const raw = (objective ?? "").trim()
  if (!raw) {
    return {
      raw: "",
      kinds: ["explore", "test_workflow", "find_defects"],
      prefersCollectionOnly: false,
      readOnly: false,
      subgoals: [
        subgoal("discover-features", "Discover features on the initial screen", "explore", "features.length > 0"),
        subgoal("execute-workflows", "Execute prioritized business workflow cases", "test_workflow", "executedCases > 0 OR budget exhausted with attempts"),
        subgoal("detect-defects", "Run transition defect analysis on executed steps", "find_defects", "defect analysis completed for executed cases"),
      ],
    }
  }

  const kinds: GoalKind[] = []
  const collectionTargetCount = COLLECTION_RE.test(raw) ? countFromText(raw) ?? 20 : undefined
  if (collectionTargetCount !== undefined) kinds.push("inspect_collection")
  if (EXPLORE_RE.test(raw)) kinds.push("explore")
  if (DEFECT_RE.test(raw)) kinds.push("find_defects")
  if (WORKFLOW_RE.test(raw)) kinds.push("test_workflow")
  if (REGRESSION_RE.test(raw)) kinds.push("generate_regression")
  if (BUSINESS_RE.test(raw) || API_RE.test(raw)) kinds.push("verify_business_rule")

  if (kinds.length === 0) {
    kinds.push("explore", "test_workflow", "find_defects")
  }

  // Collection-only when the objective is about records and nothing else. An objective that also
  // asks to explore still needs the screens found first: records are rarely on the start screen.
  const prefersCollectionOnly =
    kinds.includes("inspect_collection") &&
    !kinds.includes("test_workflow") &&
    !kinds.includes("explore") &&
    !WORKFLOW_RE.test(raw) &&
    (/\bonly\b|\bjust\b/i.test(raw) || COLLECTION_RE.test(raw))

  const subgoals: Subgoal[] = []
  if (kinds.includes("inspect_collection") && collectionTargetCount !== undefined) {
    const n = collectionTargetCount
    subgoals.push(
      subgoal("discover-listing", "Discover listing / collection pattern", "inspect_collection", "collection config derived from observation"),
      subgoal("identify-records", "Identify record containers and stable identities", "inspect_collection", "itemQuery + identity strategy validated"),
      subgoal("resolve-pagination", "Resolve pagination strategy (Load More / Next / infinite scroll)", "supporting", "pagination strategy selected or none needed"),
      subgoal(
        "inspect-details",
        `Inspect ${n} unique detail pages`,
        "inspect_collection",
        `detail_verified records >= ${n}`,
        { progress: `0/${n}`, progressCurrent: 0, progressTarget: n },
      ),
      subgoal("verify-fields", "Verify required fields on detail pages", "inspect_collection", "each completed record has detail_verified status"),
      subgoal("export-csv", "Export verified records to CSV", "inspect_collection", "CSV written when records exist"),
      subgoal("report-completion", "Report collection completion against target", "inspect_collection", "completion predicate evaluated honestly"),
    )
  }
  if (kinds.includes("explore") && !prefersCollectionOnly) {
    subgoals.push(subgoal("explore-screens", "Explore unvisited screens within budget", "explore", "explore phase completed or skipped by budget"))
  }
  if (kinds.includes("test_workflow") && !prefersCollectionOnly) {
    subgoals.push(subgoal("execute-workflows", "Execute prioritized workflow / advanced generator cases", "test_workflow", "cases executed or none applicable"))
  }
  if (kinds.includes("find_defects") && !prefersCollectionOnly) {
    subgoals.push(subgoal("detect-defects", "Analyze step transitions for defects", "find_defects", "per-step defect analysis completed"))
  }
  if (kinds.includes("verify_business_rule")) {
    subgoals.push(subgoal("persistence-oracles", "Apply persistence / cross-view / API contract oracles when evidence exists", "verify_business_rule", "oracles invoked where signals support them"))
    if (API_RE.test(raw)) {
      subgoals.push(subgoal("api-functional", "Discover routes and execute authorized API functional tests", "verify_business_rule", "api_discover_routes and api_run_tests completed or blocked honestly"))
    }
  }
  if (kinds.includes("generate_regression")) {
    subgoals.push(subgoal("export-regression", "Export Playwright regression scripts for executed cases", "generate_regression", "exportedPlaywrightTests populated"))
  }

  return { raw, kinds, collectionTargetCount, prefersCollectionOnly, readOnly: READ_ONLY_RE.test(raw), subgoals }
}

export function updateSubgoal(
  goals: Subgoal[],
  id: string,
  patch: Partial<Subgoal>,
): Subgoal[] {
  return goals.map(g => (g.id === id ? { ...g, ...patch } : g))
}

export function evaluateObjectiveCompletion(subgoals: Subgoal[]): {
  overallCompleted: boolean
  completedSubgoals: string[]
  incompleteSubgoals: string[]
  blockedSubgoals: string[]
} {
  const completedSubgoals = subgoals.filter(s => s.status === "COMPLETED").map(s => s.id)
  const blockedSubgoals = subgoals.filter(s => s.status === "BLOCKED").map(s => s.id)
  const incompleteSubgoals = subgoals
    .filter(s => !["COMPLETED", "SKIPPED"].includes(s.status))
    .map(s => s.id)
  const required = subgoals.filter(s => s.kind !== "supporting" && s.status !== "SKIPPED")
  const overallCompleted =
    required.length > 0 && required.every(s => s.status === "COMPLETED") && blockedSubgoals.length === 0
  return { overallCompleted, completedSubgoals, incompleteSubgoals, blockedSubgoals }
}
