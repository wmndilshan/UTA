/**
 * Scores preserved trial evidence against the evaluator's frozen labels — after the runs, and
 * never inside the agent's reach. The only scoring code is packages/adapter-web/test/
 * defectScorer.ts; this file just adapts what UTA recorded into the scorer's input.
 *
 *   node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts [--label before-fix|after-fix]
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import {
  formatPercent,
  formatPredictionReports,
  scoreDefectDetection,
  type DetectionScores,
  type ScoredGroundTruthDefect,
  type ScoredPrediction,
} from "../../../packages/adapter-web/test/defectScorer"
import { datasetDigest, loadDataset, verifyDataset } from "./dataset"
import { groundTruth, BENCHMARK_ROOT, REPO_ROOT, type LabelledDefect } from "./variants"
import type { TrialRecord } from "./run-trial"

const TRIALS_ROOT = resolve(REPO_ROOT, ".runs/defect-benchmark/trials")
/** Trials whose source snapshot predates the benchmark fixes, kept apart from the after-fix runs. */
const BEFORE_FIX_TRIALS_ROOT = resolve(REPO_ROOT, ".runs/defect-benchmark/trials-before-fix")
const VARIANTS_TMP = resolve(REPO_ROOT, ".runs/defect-benchmark/variants-tmp")

/** A labelled defect in the scorer's shape: class, aliases and the location constraint. */
export function toScoredLabel(defect: LabelledDefect): ScoredGroundTruthDefect {
  return {
    defectId: defect.defectId,
    kind: defect.kind,
    aliases: defect.aliases,
    ...(defect.location.urlPattern !== undefined ? { location: { urlPattern: defect.location.urlPattern, anyOfText: defect.location.anyOfText } } : {}),
    ...(defect.location.route !== undefined ? { location: { route: defect.location.route } } : {}),
    reference: defect.reference,
    actual: defect.actual,
  }
}

/** A web prediction exactly as the session recorded it. */
export function webPredictions(report: { defects?: unknown }): ScoredPrediction[] {
  return ((report.defects ?? []) as Array<{
    kind: string
    title: string
    description?: string
    evidence?: { location?: string; targetLabel?: string; action?: string; context?: string }
  }>).map(defect => ({
    kind: defect.kind,
    title: defect.title,
    description: defect.description,
    location: defect.evidence?.location,
    targetLabel: defect.evidence?.targetLabel ?? defect.evidence?.action,
    context: defect.evidence?.context,
  }))
}

/** An API finding as a prediction: class from the probe's business rule, location = request line. */
export function apiPredictions(report: { apiTesting?: { findings?: unknown } }): { predictions: ScoredPrediction[]; unverified: number } {
  const findings = (report.apiTesting?.findings ?? []) as Array<{ kind: string; confidence: string; summary: string; endpoint?: string; businessRule?: string; method?: string; path?: string }>
  const predictions: ScoredPrediction[] = []
  let unverified = 0
  for (const finding of findings) {
    if (finding.confidence !== "CONFIRMED" && finding.confidence !== "SUSPECTED") {
      unverified++
      continue
    }
    const request = `${finding.method ?? ""} ${finding.path ?? finding.endpoint ?? ""}`.trim()
    const line = request.length > 1 ? request : (finding.summary.match(/^(?:GET|POST|PUT|PATCH|DELETE)\s+\S+/)?.[0] ?? "")
    const rule = finding.businessRule ?? ruleFromTitle(finding.summary)
    predictions.push({ kind: rule, location: line, title: finding.summary, description: `${finding.kind} ${finding.confidence}` })
  }
  return { predictions, unverified }
}

/** The generator titles every probe with its business rule in words; recover it when untyped. */
function ruleFromTitle(summary: string): string {
  if (/total matches/i.test(summary)) return "arithmetic_total"
  if (/unknown id/i.test(summary)) return "not_found"
  if (/discountPercent/i.test(summary)) return "discount_cap"
  if (/rejects empty/i.test(summary)) return "required_field"
  return "status_probe"
}

export interface CaseScore {
  caseId: string
  trials: Array<{ trialId: string; blocked: boolean; utaSourceDigest?: string }>
  scores: DetectionScores
  notes: string[]
}

export function scoreCase(caseId: string, options: { trialsRoot?: string } = {}): CaseScore {
  const dataset = loadDataset()
  const evaluationCase = dataset.cases.find(candidate => candidate.caseId === caseId)
  if (!evaluationCase) throw new Error(`unknown case ${caseId}`)
  const root = options.trialsRoot ?? TRIALS_ROOT
  // The CLI is the evaluated entry point; MCP trials of the same case are compared separately
  // (CLI/MCP consistency), never pooled into a defect-accuracy score.
  const trials = existsSync(root)
    ? readdirSync(root).filter(name => name.startsWith(`${caseId}--t`) && name.endsWith("--cli")).sort((a, b) => Number(a.match(/--t(\d+)/)?.[1]) - Number(b.match(/--t(\d+)/)?.[1]))
    : []
  const notes: string[] = []
  const labels = groundTruth(evaluationCase.applicationId)
  const seeded = evaluationCase.healthyControl ? [] : labels.defects.filter(defect => evaluationCase.groundTruthDefects.includes(defect.defectId)).map(toScoredLabel)

  const perTrial: Array<{ trial: TrialRecord; predictions: ScoredPrediction[] }> = []
  for (const name of trials) {
    const dir = join(root, name)
    const record = JSON.parse(readFileSync(join(dir, "trial.json"), "utf8")) as TrialRecord
    if (record.blocked) {
      perTrial.push({ trial: record, predictions: [] })
      notes.push(`${name}: BLOCKED — ${record.blocked}`)
      continue
    }
    if (record.datasetDigest !== datasetDigest()) notes.push(`${name}: ran under dataset digest ${record.datasetDigest.slice(0, 12)}, current is ${datasetDigest().slice(0, 12)}`)
    const reportPath = join(dir, record.reportFile ?? "autonomous-report.json")
    if (!existsSync(reportPath)) {
      notes.push(`${name}: no report preserved`)
      perTrial.push({ trial: record, predictions: [] })
      continue
    }
    const report = JSON.parse(readFileSync(reportPath, "utf8"))
    perTrial.push({ trial: record, predictions: evaluationCase.platform === "web" ? webPredictions(report) : apiPredictions(report).predictions })
  }

  // Each trial is scored as its own app instance so repeats across trials are not merged.
  const apps = perTrial.map(({ trial }) => ({ appId: trial.trialId, seededDefects: seeded }))
  const predictionsByApp = Object.fromEntries(perTrial.map(({ trial, predictions }) => [trial.trialId, predictions]))
  const scores = scoreDefectDetection(apps, predictionsByApp)
  return { caseId, trials: perTrial.map(({ trial }) => ({ trialId: trial.trialId, blocked: Boolean(trial.blocked), utaSourceDigest: trial.utaSourceDigest })), scores, notes }
}

function markdown(caseScores: CaseScore[]): string {
  const lines: string[] = []
  lines.push("| case | trials | labeled | TP | FP | FN | dup | healthy | precision | recall | F1 |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
  for (const { caseId, trials, scores } of caseScores) {
    lines.push(`| ${caseId} | ${trials.length} | ${scores.totalGroundTruthDefects} | ${scores.truePositives} | ${scores.falsePositives} | ${scores.falseNegatives} | ${scores.duplicates} | ${scores.healthyControlFindings} | ${formatPercent(scores.precision)} | ${formatPercent(scores.recall)} | ${formatPercent(scores.f1)} |`)
  }
  return lines.join("\n")
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(BENCHMARK_ROOT, "harness", "score.ts")) {
  const labelIndex = process.argv.indexOf("--label")
  const label = labelIndex >= 0 ? (process.argv[labelIndex + 1] ?? "unlabelled") : "unlabelled"
  const problems = verifyDataset(VARIANTS_TMP)
  if (problems.length) {
    console.error(`dataset is not at its frozen state:\n  ${problems.join("\n  ")}`)
    process.exit(2)
  }
  const dataset = loadDataset()
  // A label names a distinct set of preserved trials: the pre-fix baseline or the after-fix runs.
  // Trials from two different source snapshots are never pooled into one score.
  const trialsRoot = label === "before-fix" ? BEFORE_FIX_TRIALS_ROOT : TRIALS_ROOT
  const caseScores = dataset.cases.map(testCase => scoreCase(testCase.caseId, { trialsRoot }))
  const outDir = resolve(REPO_ROOT, ".runs/defect-benchmark/scores", label)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, "scores.json"), `${JSON.stringify({ label, generatedAt: new Date().toISOString(), datasetDigest: datasetDigest(), cases: caseScores }, null, 2)}\n`)
  const text = [
    `# Defect benchmark scores — ${label}`,
    "",
    `trials: ${relative(REPO_ROOT, trialsRoot)}`,
    `dataset digest: ${datasetDigest()} (frozen ${dataset.frozenAt})`,
    "",
    markdown(caseScores),
    "",
    ...caseScores.flatMap(({ caseId, scores }) => ["## " + caseId, "", "```", formatPredictionReports(scores) || "(no predictions)", "```", ""]),
  ].join("\n")
  writeFileSync(join(outDir, "scores.md"), text)
  console.log(text)
  console.log(`written: ${relative(REPO_ROOT, outDir)}/`)
}

export { relative }
