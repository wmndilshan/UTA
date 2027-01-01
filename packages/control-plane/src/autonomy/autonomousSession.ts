import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  emptySignals,
  TestCase,
  type AppTarget,
  type DeviceDriver,
  type HumanChannel,
  type Observation,
  type Platform,
  type RunReport,
} from "@uta/core"
import {
  admitGeneratedCases,
  buildAdvancedGeneratedCases,
  buildKnowledgeModel,
  compileCase,
  discoverFeatures,
  exportToPlaywrightScript,
  formRichness,
  generateBusinessWorkflows,
  generateObservationGroundedCases,
  generateStatefulSuite,
  openScreenStep,
  TestDataGenerator,
  type DiscoveredFeature,
  type GeneratedCaseSource,
  type GeneratedWorkflowSuite,
  type ProvenancedTestCase,
} from "@uta/testgen"
import type { ModelTiers } from "@uta/llm"
import { writeRunReport, writeSessionReports } from "@uta/reporting"
import { runCase } from "../runner"
import { exploreApp, type ExploredScreen } from "./explore"
import {
  discoverMultiScreenApplication,
  type MultiScreenDiscoveryResult,
} from "./multiScreenDiscovery"
import { probeBusinessInvariants } from "./businessProbes"
import {
  detectDefectsInTransition,
  type DiscoveredDefect,
} from "../defects/defectDiscovery"
import {
  investigateDefect,
  type DefectReport,
} from "../defects/defectInvestigation"
import {
  candidateFingerprint,
  candidateFromCollectionFailure,
  findingFromCandidate,
  investigationFromCandidate,
  reproduceCollectionCandidate,
  type CollectionDefectCandidate,
} from "../defects/collectionDefects"
import {
  detectOracleDisagreements,
  verifyPersistenceAcrossLevels,
} from "../defects/networkCorrelation"
import {
  evaluateTemporalCorrectness,
  runBusinessOracles,
  type BusinessOracleResult,
} from "../defects/businessOracles"
import { declaredSortOrder } from "@uta/core"
import {
  calculateFunctionalCoverage,
  caseExercisesCategory,
  type FunctionalCoverageReport,
} from "./coverageIntelligence"
import { writeVerifiedRecordsCsv, type VerifiedRecord } from "./collectionWorkflow"
import { collectionSites, type CollectionSite, type ScreenVisit } from "./collectionInventory"
import { startCollectionRun, type CollectionFailure, type CollectionOutcome, type CollectionRun } from "./collectionVerification"
import { enumerateCollection, mergeEnumeratedRecords, repeatsCollection, shouldEnumerate } from "./collectionEnumeration"
import { withReadOnlyGuard } from "../readOnlyGuard"
import {
  evaluateObjectiveCompletion,
  parseObjective,
  updateSubgoal,
  type GoalKind,
  type ParsedObjective,
  type Subgoal,
} from "./goals"
import type { SkillStore } from "../planning/skills"
import { runQaToolWorkflow, type ToolOrchestrationReport } from "./toolOrchestration"
import {
  buildSchedule,
  canStartNextCase,
  scoreCaseForObjective,
  type SchedulePlan,
} from "./testScheduler"
import {
  checkpointPathFor,
  loadAutonomousCheckpoint,
  pendingCasesFromCheckpoint,
  saveAutonomousCheckpoint,
  targetMatchesCheckpoint,
  type AutonomousSessionCheckpoint,
} from "./sessionCheckpoint"
import {
  dedupeDiscoveredDefects,
  uniqueDefectsAsDiscovered,
  type UniqueDefect,
} from "../defects/defectDedupe"

export interface AutonomousBudgets {
  maxActions?: number
  maxScreens?: number
  maxTestCases?: number
  maxRuntimeMs?: number
  maxLlmCalls?: number
  maxCostUsd?: number
  maxRecoveryAttempts?: number
}

export interface AutonomousSessionOptions {
  driver: DeviceDriver
  appId: string
  target?: AppTarget
  /** Natural-language testing objective. Drives collection vs workflow routing. */
  objective?: string
  budgets?: AutonomousBudgets
  allowDestructive?: boolean
  disposableEnv?: boolean
  human?: HumanChannel
  tiers?: ModelTiers
  skills?: SkillStore
  dataGenerator?: TestDataGenerator
  /** Directory for collection CSV / checkpoints (default: .uta/session). */
  artifactDir?: string
  /** authorized workspace for command/git/memory tool orchestration. */
  workspaceRoot?: string
  /** When set with workspaceRoot, run QA tool workflow (discover/git/tests/memory). */
  enableQaTools?: boolean
  executeWorkspaceTests?: boolean
  startAut?: { executable: string; args?: string[]; readinessUrl?: string; cwd?: string }
  /** authorized AUT origin for API/cross-layer testing via QA tools. */
  apiBaseUrl?: string
  includeApiMutations?: boolean
  /** Resume from a prior autonomous-checkpoint.json (or its directory). */
  resumeFrom?: string
  onEvent?: (event: AutonomousSessionEvent) => void
}

export interface AutonomousSessionEvent {
  type: "phase" | "feature" | "test-start" | "test-end" | "defect" | "budget" | "info"
  message: string
  data?: unknown
}

export interface CollectionProgressReport {
  targetCount: number
  /** Records whose detail was reached and asserted in this session. */
  detailVerified: number
  /** Records verified by an earlier session of this objective and not repeated. */
  verifiedEarlier: number
  listingOnly: number
  uniqueIds: number
  status: "NOT_RUN" | "COMPLETED" | "PARTIAL" | "BLOCKED" | "FAILED" | "CONFIG_FAILED"
  paginationStrategy?: string
  csvPath?: string
  checkpointPath?: string
  /** Why records were not verified, with how many records each reason accounts for. */
  failures: string[]
  failureCounts?: Partial<Record<CollectionFailure, number>>
  resumeAvailable: boolean
  /** Screens looked at for collections. */
  screensSearched?: number
  /** Records seen on listings (a lazy list shows a window only). */
  recordsObserved?: number
  /** Records that could be told from the others. */
  identifiable?: number
  ambiguous?: number
  /** Records whose detail was attempted. */
  selected?: number
  /** Listing values asserted on details and found there. */
  fieldsAsserted?: number
  /** Records whose detail showed at least one listing value that was asserted and found. */
  fieldVerified?: number
  /** Records verified by name only, because the destination repeated no listing value. */
  nameOnlyVerified?: number
  /** What was found and what became of each record, per collection. */
  collections?: CollectionOutcome[]
  /**
   * Supported listing/detail contradictions. A candidate is not a confirmed defect until a
   * fresh reproduction agrees; unadmitted candidates stay here and are not counted in `defects`.
   */
  defectCandidates?: CollectionDefectCandidate[]
}

export interface AutonomousSessionReport {
  sessionId: string
  appId: string
  platform: Platform
  startedAt: string
  endedAt: string
  durationMs: number
  stoppingReason:
    | "all_objectives_completed"
    | "budget_exhausted_actions"
    | "budget_exhausted_time"
    | "budget_exhausted_cases"
    | "budget_exhausted_llm_calls"
    | "budget_exhausted_cost"
    | "blocked"
    | "driver_lost"
    | "partial_objectives"
  /** Raw objective string (may be empty). */
  goal: string
  goalKinds: GoalKind[]
  subgoals: Subgoal[]
  completedSubgoals: string[]
  incompleteSubgoals: string[]
  objectiveCompleted: boolean
  collectionProgress?: CollectionProgressReport
  features: DiscoveredFeature[]
  screens: ExploredScreen[]
  generatedCases: TestCase[]
  generatedTestSources?: Array<{ key: string; source: GeneratedCaseSource; rationale: string }>
  executedCases: TestCase[]
  runReports: RunReport[]
  defects: DiscoveredDefect[]
  investigations: DefectReport[]
  confirmedDefects: DiscoveredDefect[]
  suspectedDefects: DiscoveredDefect[]
  /** deduplicated defect identities. */
  uniqueDefects?: UniqueDefect[]
  defectDedup?: { totalObservations: number; uniqueCount: number; duplicateRate: number }
  /** scheduler plan summary. */
  schedule?: {
    queued: number
    deferred: number
    reserveMs: number
    deferredReasons: Array<{ key: string; reason: string }>
  }
  checkpointPath?: string
  /** Aggregate HTML/JUnit artifacts written under artifactDir/reports. */
  sessionArtifacts?: { reportsDir: string; junit: string; index: string }
  coverage: {
    featureCoverage: Record<string, { total: number; tested: number; percent: number }>
    screenCoverage: { visited: number; known: number; percent: number }
    overallPercent: number
    featuresDiscovered: number
    workflowsGenerated: number
    workflowsExecuted: number
    assertionsEvaluated: number
  }
  functionalCoverage?: FunctionalCoverageReport
  exportedPlaywrightTests?: Array<{ testKey: string; script: string }>
  resumeAvailable: boolean
  /** multi-screen application understanding. */
  multiScreen?: {
    screenCount: number
    entityCount: number
    relationshipCount: number
    summary: string
    screens: Array<{ title: string; via: string; location?: string; featureCount: number }>
  }
  /** generator admission stats. */
  generatorStats?: {
    generated: number
    admitted: number
    skipped: number
    executed: number
    passed: number
    failed: number
    incomplete: number
    skippedReasons: Array<{ key: string; reasons: string[] }>
  }
  /** business oracle evaluations. */
  businessOracles?: BusinessOracleResult[]
  /** multi-tool QA orchestration against workspace. */
  qaToolWorkflow?: import("./toolOrchestration").ToolOrchestrationReport
  budgetUsage: {
    actions: number
    screens: number
    testCases: number
    runtimeMs: number
    llmCalls: number
    estimatedCostUsd: number
  }
  summary: string
}

function enrichDefect(
  defect: DiscoveredDefect,
  meta: { caseKey: string; stepIndex: number; action?: string },
): DiscoveredDefect {
  return {
    ...defect,
    evidence: {
      ...defect.evidence,
      context: [defect.evidence.context, `case=${meta.caseKey}`, `step=${meta.stepIndex}`, meta.action ? `action=${meta.action}` : ""]
        .filter(Boolean)
        .join("; "),
    },
  }
}

/**
 * End-to-End Zero-Script Autonomous Testing Operation.
 * Verifies collections through generated cases like every other objective, unifies advanced
 * generators, uses per-step observations for defect attribution, and reports honest completion.
 */

/**
 * Words too general to point at a screen. Everything else an objective says is a hint for which
 * navigation entries to visit first (an objective about offers, merchants and banners reaches
 * those screens before settings or logs).
 */
const OBJECTIVE_STOP_WORDS = new Set([
  "and", "the", "for", "its", "their", "them", "they", "this", "that", "with", "from", "into", "onto",
  "about", "all", "any", "are", "not", "read", "only", "non", "explore", "discover", "identify",
  "open", "test", "verify", "check", "inspect", "available", "identifiable", "record", "records",
  "detail", "details", "collection", "collections", "workflow", "workflows", "filter", "filters",
  "filtering", "search", "navigation", "application", "dashboard", "admin", "page", "pages",
  "screen", "screens",
])

function objectiveTopics(raw: string): string[] {
  return [...new Set((raw.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter(word => !OBJECTIVE_STOP_WORDS.has(word)))]
}

/**
 * Observes the application and, when something else is in front of it (another application's
 * interstitial after a launch, a system dialog that has been dismissed), returns to it. Bounded:
 * a device that keeps leaving the application is reported as it is, not chased.
 */
async function settleInApp(
  driver: DeviceDriver,
  log: (type: AutonomousSessionEvent["type"], message: string) => void,
  onActions: (count: number) => void,
): Promise<Observation> {
  let observation = await driver.observe()
  for (let attempt = 0; attempt < 3 && !observation.app.foreground && !observation.app.blocker; attempt++) {
    log("info", `The application is not in front (${observation.app.location ?? "another application"}); returning to it`)
    await driver.perform({ type: "wait", ms: 1500 })
    onActions(1)
    observation = await driver.observe()
    if (observation.app.foreground) break
    await driver.perform({ type: "back" })
    await driver.perform({ type: "wait", ms: 800 })
    onActions(2)
    observation = await driver.observe()
  }
  return observation
}
export async function runAutonomousTestingSession(
  options: AutonomousSessionOptions,
): Promise<AutonomousSessionReport> {
  const sessionId = randomUUID()
  const startedAt = new Date().toISOString()
  const startTime = Date.now()
  const appId = options.appId
  let driver = options.driver
  const artifactDir = options.artifactDir ?? join(".uta", "session", sessionId)
  mkdirSync(artifactDir, { recursive: true })
  const reportsDir = join(artifactDir, "reports")

  let qaToolWorkflow: ToolOrchestrationReport | undefined
  if (options.workspaceRoot && options.enableQaTools !== false) {
    try {
      qaToolWorkflow = await runQaToolWorkflow({
        workspaceRoot: options.workspaceRoot,
        stateDir: artifactDir,
        repositoryId: options.workspaceRoot,
        objective: options.objective,
        startAut: options.startAut,
        human: options.human,
        allowInteractiveApproval: Boolean(options.human),
        executeTests: options.executeWorkspaceTests ?? true,
        baseUrl: options.apiBaseUrl
          ?? (options.target && "baseUrl" in options.target ? options.target.baseUrl : undefined),
        includeApiMutations: options.includeApiMutations,
      })
      options.onEvent?.({
        type: "info",
        message: `QA tools: ${qaToolWorkflow.steps.map(s => `${s.tool}=${s.status}`).join(", ")}`,
        data: qaToolWorkflow,
      })
    } catch (err) {
      options.onEvent?.({
        type: "info",
        message: `QA tool workflow failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  const budgets: Required<AutonomousBudgets> = {
    maxActions: options.budgets?.maxActions ?? 50,
    maxScreens: options.budgets?.maxScreens ?? 10,
    maxTestCases: options.budgets?.maxTestCases ?? 10,
    maxRuntimeMs: options.budgets?.maxRuntimeMs ?? 120_000,
    maxLlmCalls: options.budgets?.maxLlmCalls ?? 15,
    maxCostUsd: options.budgets?.maxCostUsd ?? 1.0,
    maxRecoveryAttempts: options.budgets?.maxRecoveryAttempts ?? 2,
  }

  const parsed: ParsedObjective = parseObjective(options.objective)
  if (parsed.readOnly) driver = withReadOnlyGuard(driver)
  let subgoals = parsed.subgoals

  const log = (type: AutonomousSessionEvent["type"], message: string, data?: unknown) => {
    if (options.onEvent) options.onEvent({ type, message, data })
  }

  // Durable per-case artifacts (report.json / junit.xml / report.html), written as
  // soon as a case finishes so a crashed session still leaves its evidence behind.
  const writeCaseReport = (report: RunReport) => {
    try {
      const slug = report.caseKey.replace(/[^A-Za-z0-9_.-]/g, "_")
      writeRunReport(report, join(reportsDir, "cases", slug))
    } catch (err) {
      log("info", `Per-case report write failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  log("phase", `Starting Autonomous Testing Session [${sessionId}] for app "${appId}" (${driver.platform})`)
  if (parsed.raw) log("info", `Objective: ${parsed.raw} → kinds=[${parsed.kinds.join(", ")}]`)

  let actionsUsed = 0
  let screensVisitedCount = 0
  let costUsedUsd = 0
  let stoppingReason: AutonomousSessionReport["stoppingReason"] = "all_objectives_completed"
  let collectionProgress: CollectionProgressReport | undefined
  let resumeAvailable = false
  // Cases an earlier, interrupted session already executed. A resumed run keeps them: a second
  // interruption must not forget them and repeat state-changing work on the next resume.
  let priorCompletedKeys: string[] = []
  let priorCaseProgress: AutonomousSessionCheckpoint["caseProgress"] = []
  let remainingAdmittedCases: TestCase[] = []
  // Attempted cases that never tested the application: the driver was gone before or during them.
  // They stay pending, so a resume retries them instead of treating them as covered.
  const notCompletedKeys = new Set<string>()

  const generatedCases: TestCase[] = []
  const generatedTestSources: Array<{ key: string; source: GeneratedCaseSource; rationale: string }> = []
  const executedCases: TestCase[] = []
  const runReports: RunReport[] = []
  const allDiscoveredDefects: DiscoveredDefect[] = []
  const investigations: DefectReport[] = []
  const collectionCandidates: CollectionDefectCandidate[] = []
  const admittedCandidateKeys = new Set<string>()

  // 1. Initial State & Observation
  log("phase", "Phase 1: Observing initial application state and discovering features")
  await driver.perform({ type: "launchApp", reset: false })
  actionsUsed++
  let initialObs = await settleInApp(driver, (type, message) => log(type, message), actions => { actionsUsed += actions })
  screensVisitedCount++

  let discovery = discoverFeatures(initialObs)
  log("feature", `Discovered ${discovery.features.length} features and ${discovery.objectives.length} objectives`, discovery.features)

  let knowledge = buildKnowledgeModel({
    appId,
    platform: driver.platform,
    observation: initialObs,
  })

  let multiScreenResult: MultiScreenDiscoveryResult | undefined
  const businessOracleResults: BusinessOracleResult[] = []
  let generatorStats: AutonomousSessionReport["generatorStats"]
  let sessionSchedule: AutonomousSessionReport["schedule"]
  let sessionCheckpointPath: string | undefined
  let uniqueDefectReport: AutonomousSessionReport["uniqueDefects"]
  let defectDedupReport: AutonomousSessionReport["defectDedup"]

  // multi-screen discovery before generators. A collection objective needs it too — records are
  // rarely on the start screen — but then nothing else is done with the screens.
  const wantsCollections = parsed.kinds.includes("inspect_collection")
  if ((!parsed.prefersCollectionOnly || wantsCollections) && budgets.maxScreens > 1) {
    log("phase", "Phase 1b: Multi-screen application understanding")
    try {
      multiScreenResult = await discoverMultiScreenApplication({
        driver,
        appId,
        maxScreens: Math.min(budgets.maxScreens, 8),
        maxActions: Math.min(20, Math.max(6, Math.floor(budgets.maxActions / 3))),
        // On a slow device exploring would otherwise use up the whole session and test nothing.
        maxMs: budgets.maxRuntimeMs / 3,
        preferLabels: [
          "defect",
          "form",
          "search",
          "list",
          "crud",
          "async",
          "setting",
          "product",
          "order",
          "customer",
          "dashboard",
          // The screens the objective names are the ones to reach first.
          ...objectiveTopics(parsed.raw),
        ],
        onEvent: msg => log("info", `[MultiScreen] ${msg}`),
      })
      actionsUsed += multiScreenResult.actionsUsed
      screensVisitedCount = Math.max(screensVisitedCount, multiScreenResult.screens.length)
      discovery = multiScreenResult.discovery
      knowledge = multiScreenResult.knowledge
      log("feature", `Multi-screen: ${multiScreenResult.summary}`, multiScreenResult.screens)
      if (multiScreenResult.screens.length > 0) {
        subgoals = updateSubgoal(subgoals, "explore-screens", {
          status: "COMPLETED",
          progress: `${multiScreenResult.screens.length} screens via multi-screen discovery`,
          evidence: multiScreenResult.screens.slice(0, 8).map(s => s.title || s.signature),
        })
      }

      // Return to a cold hub before generators/execution so cases targeting
      // dashboard nav controls are resolvable after deep exploration.
      try {
        await driver.perform({ type: "launchApp", reset: false })
        actionsUsed++
        initialObs = await settleInApp(driver, (type, message) => log(type, message), actions => { actionsUsed += actions })
      } catch (err) {
        log("info", `Hub restore after multi-screen note: ${String(err)}`)
      }

      // Evidence-driven business probes (arithmetic/sort/validation/persistence/async)
      if (
        !parsed.prefersCollectionOnly &&
        !parsed.readOnly &&
        (parsed.kinds.includes("find_defects") ||
          parsed.kinds.includes("verify_business_rule") ||
          parsed.kinds.includes("explore") ||
          parsed.raw.length > 0)
      ) {
        try {
          const probes = await probeBusinessInvariants({
            driver,
            observations: multiScreenResult.observations,
            maxActions: Math.min(16, Math.max(6, Math.floor((budgets.maxActions - actionsUsed) / 3))),
          })
          actionsUsed += probes.actionsUsed
          for (const o of probes.oracles) businessOracleResults.push(o)
          for (const d of probes.defects) {
            if (!allDiscoveredDefects.some(x => x.kind === d.kind && x.title === d.title)) {
              allDiscoveredDefects.push(d)
              log("defect", `[PROBE] ${d.title}`, d)
            }
          }
          for (const n of probes.notes) log("info", `[Probe] ${n}`)
        } catch (err) {
          log("info", `Business probe note: ${String(err)}`)
        }
      }
    } catch (err) {
      log("info", `Multi-screen discovery note: ${String(err)}`)
    }
  }

  subgoals = updateSubgoal(subgoals, "discover-features", {
    status: discovery.features.length > 0 ? "COMPLETED" : "PARTIAL",
    progress: `${discovery.features.length} features across ${multiScreenResult?.screens.length ?? 1} screens`,
    evidence: discovery.features.slice(0, 8).map(f => f.name),
  })

  // The checkpoint of the run being resumed, once its target is confirmed to be this one. It is
  // read before anything is prepared: records verified earlier are not done again, and cases an
  // earlier interruption left unfinished stay so — a second interruption must not repeat work.
  const resumePath = options.resumeFrom
    ? options.resumeFrom.endsWith(".json")
      ? options.resumeFrom
      : checkpointPathFor(options.resumeFrom)
    : undefined
  const loadedCheckpoint = resumePath ? loadAutonomousCheckpoint(resumePath) : null
  let acceptedCheckpoint: AutonomousSessionCheckpoint | null = null
  if (loadedCheckpoint) {
    const identity = {
      packageName: options.target && "packageName" in options.target ? options.target.packageName : undefined,
      baseUrl: options.target && "baseUrl" in options.target ? options.target.baseUrl : undefined,
      serial: options.target && "serial" in options.target ? options.target.serial : undefined,
      screenBridgeUrl: options.target && "screenBridgeUrl" in options.target ? options.target.screenBridgeUrl : undefined,
    }
    const match = targetMatchesCheckpoint(loadedCheckpoint, identity)
    if (!match.ok) {
      log("info", `Resume checkpoint rejected: ${match.reason}`)
    } else {
      acceptedCheckpoint = loadedCheckpoint
      priorCompletedKeys = loadedCheckpoint.completedCaseKeys
      priorCaseProgress = loadedCheckpoint.caseProgress ?? []
      resumeAvailable = true
      for (const finding of loadedCheckpoint.collectionFindings ?? []) {
        allDiscoveredDefects.push(finding as DiscoveredDefect)
        const fingerprint = candidateFingerprint({
          id: finding.id,
          collectionKey: finding.evidence.context?.match(/collection=([^;]+)/)?.[1] ?? "",
          collectionLabel: "",
          recordKey: finding.evidence.context?.match(/record=([^;]+)/)?.[1] ?? "",
          title: finding.title,
          caseKey: "",
          failure: "ASSERTION_FAILURE",
          failedAssertion: finding.evidence.context?.match(/value=([^;]+)/)?.[1] ?? "",
          observedListingValue: finding.evidence.context?.match(/value=([^;]+)/)?.[1],
          expectationSource: "EXPLICIT_LABEL",
          evidence: [],
          classification: finding.status === "confirmed" ? "CONFIRMED" : "SUSPECTED",
          reproductionAttempts: 0,
          successfulReproductions: 0,
        })
        admittedCandidateKeys.add(fingerprint)
      }
      if (loadedCheckpoint.subgoals?.length) subgoals = loadedCheckpoint.subgoals
      if (loadedCheckpoint.collectionRecords?.length) {
        log("info", `Resuming: ${loadedCheckpoint.collectionRecords.length} record(s) verified earlier are kept and not repeated`)
      }
      log("info", `Resuming: ${priorCompletedKeys.length} completed case(s) will not be repeated`)
    }
  }

  // 2. Collections: read the records on every screen that was seen, then prepare one probe per
  //    collection. The probe proves the way in before any other case is built on it.
  let collectionRun: CollectionRun | undefined
  let collectionSitesFound: CollectionSite[] = []
  let screensSearched = 0
  if (wantsCollections && parsed.collectionTargetCount) {
    log("phase", `Phase 2a: Collections — reading the records on every screen seen (target ${parsed.collectionTargetCount} verified)`)
    const visits: ScreenVisit[] = multiScreenResult?.visits.length ? multiScreenResult.visits : [{ observation: initialObs, path: [], scrolls: 0 }]
    // A screen is what it shows: a single-page application changes screens without changing its URL.
    screensSearched = new Set(visits.map(visit => visit.observation.signature)).size
    collectionSitesFound = collectionSites(visits)
    const enumerated: CollectionSite[] = []
    // With half the actions gone and records to spare, the rest belongs to verifying them.
    const spareRecords = () => actionsUsed > budgets.maxActions / 2 &&
      enumerated.reduce((sum, site) => sum + site.collection.records.filter(record => record.open && record.ambiguity === "none").length, 0) >= parsed.collectionTargetCount! * 2
    // Listing every record is only useful if time is left to verify the ones asked for.
    const enumerateUntil = Date.now() + (budgets.maxRuntimeMs - (Date.now() - startTime)) * 0.4
    const enumerateActions = actionsUsed + Math.floor((budgets.maxActions - actionsUsed) * 0.4)
    for (const site of collectionSitesFound) {
      if (repeatsCollection(site, enumerated)) {
        log("info", `Skipped a ${site.collection.kind} list that repeats one already read`)
        continue
      }
      if (!shouldEnumerate(site) || spareRecords() || actionsUsed >= enumerateActions || Date.now() >= enumerateUntil) {
        enumerated.push(site)
        continue
      }
      try {
        const result = await enumerateCollection(driver, site, {
          maxSteps: 12,
          maxRecords: Math.max(parsed.collectionTargetCount * 2, 24),
          maxMs: Math.max(5_000, enumerateUntil - Date.now()),
          maxActions: Math.max(4, enumerateActions - actionsUsed),
        })
        actionsUsed += result.scrolls + result.loadMore + site.openSteps.length + 2
        enumerated.push(mergeEnumeratedRecords(site, result))
        log("info", `Enumerated ${site.collection.label || site.collection.kind}: ${result.records.length} distinct record(s), ${result.status}`)
      } catch (err) {
        enumerated.push(site)
        log("info", `Enumeration note for ${site.collection.label || site.collection.kind}: ${String(err)}`)
      }
    }
    collectionSitesFound = enumerated
    collectionRun = startCollectionRun({
      sites: collectionSitesFound,
      targetCount: parsed.collectionTargetCount,
      alreadyVerified: acceptedCheckpoint?.collectionRecords,
    })
    for (const site of collectionSitesFound) {
      const openable = site.collection.records.filter(record => record.open).length
      log(
        "info",
        `Collection: ${site.collection.kind}${site.collection.label ? ` "${site.collection.label}"` : ""} on ${site.visit.observation.app.location ?? "the start screen"} — ${site.collection.records.length} record(s), ${openable} with a read-only way in (${site.collection.evidence[0] ?? "repeated containers"})`,
      )
    }
    const identifiable = collectionSitesFound.reduce((sum, site) => sum + site.collection.records.filter(record => record.ambiguity === "none").length, 0)
    const observed = collectionSitesFound.reduce((sum, site) => sum + site.collection.records.length, 0)
    const collectionLine = (site: CollectionSite) =>
      `${site.collection.kind}${site.collection.label ? ` "${site.collection.label}"` : ""} on ${site.visit.observation.app.location ?? "the start screen"}`
    subgoals = updateSubgoal(subgoals, "discover-listing", collectionSitesFound.length
      ? {
          status: "COMPLETED",
          evidence: collectionSitesFound.slice(0, 8).map(site => `${collectionLine(site)}: ${site.collection.records.length} record(s)`),
          progress: `${collectionSitesFound.length} collection(s) on ${screensSearched} screen(s) visited`,
        }
      : {
          status: "BLOCKED",
          blockerReason: "DISCOVERY_FAILURE: no table, list or card group of records was found on any screen visited",
          progress: `0 collections on ${screensSearched} screen(s) visited`,
          evidence: [`DISCOVERY_FAILURE: ${screensSearched} screen(s) visited, none showing a collection of records`],
        })
    subgoals = updateSubgoal(subgoals, "identify-records", identifiable > 0
      ? {
          status: "COMPLETED",
          progress: `${identifiable} of ${observed} record(s) told apart`,
          evidence: collectionSitesFound.flatMap(site => site.collection.records.slice(0, 3).map(record => `${record.identity}: ${record.title.slice(0, 60)}`)).slice(0, 10),
        }
      : {
          status: "BLOCKED",
          blockerReason: observed > 0
            ? "IDENTITY_UNAVAILABLE: the records show nothing that tells one from another"
            : "no records observed",
          progress: `0 of ${observed} record(s) told apart`,
        })
    subgoals = updateSubgoal(subgoals, "resolve-pagination", {
      status: "COMPLETED",
      progress: [...new Set(collectionSitesFound.map(site => site.collection.pagination.kind))].join(", ") || "none",
      evidence: collectionSitesFound.map(site => `${site.collection.label || site.collection.kind}: ${site.collection.pagination.evidence}${site.collection.virtualized ? "; renders a window at a time" : ""}`),
    })
    log("info", `Collections: ${collectionSitesFound.length} found, ${collectionRun.cases.length} probe case(s) prepared`)
  }
  // Records whose detail this run has verified so far, with those an earlier run verified.
  const collectionRecordsNow = (): NonNullable<AutonomousSessionCheckpoint["collectionRecords"]> => {
    const merged = new Map<string, { collectionKey: string; recordKey: string; title: string }>()
    for (const item of [...(acceptedCheckpoint?.collectionRecords ?? []), ...(collectionRun?.verifiedRecords({ reports: runReports, stoppingReason }) ?? [])]) {
      merged.set(`${item.collectionKey}|${item.recordKey}`, item)
    }
    return [...merged.values()]
  }

  // 3. Generated cases. Collections first; unless the objective is only about them, the workflow
  //    and advanced generator suites follow. All take the same gates, schedule and execution loop.
  const collectionOnly = parsed.prefersCollectionOnly
  for (const item of collectionRun?.cases ?? []) {
    generatedCases.push(item.provenance.testCase)
    generatedTestSources.push({ key: item.provenance.testCase.key, source: item.provenance.source, rationale: item.provenance.rationale })
  }
  {
    // Every screen observed, for anything that must be grounded on what the application shows.
    const observedScreens = multiScreenResult?.observations?.length ? multiScreenResult.observations : [initialObs]
    // The screen with the most to fill in is where the workflow templates are grounded and where
    // their targets must resolve; a form is rarely on the application's first screen. Ties go to
    // the richest screen (tables/forms), not merely to the last page navigated (often Settings).
    const richness = (observation: Observation) => {
      const nodes = observation.root ? (observation.nodeCount ?? 0) : 0
      const text = `${observation.app.title ?? ""} ${observation.app.location ?? ""}`.toLowerCase()
      return nodes + (/(product|order|customer|list|table|catalog)/.test(text) ? 50 : 0)
    }
    const workflowScreen = [...observedScreens].sort((a, b) => formRichness(b) - formRichness(a) || richness(b) - richness(a))[0]!

    if (parsed.readOnly && !collectionOnly) {
      log("info", "Read-only objective: write-oriented workflow, advanced and CRUD generators are not run")
    }
    if (!collectionOnly && !parsed.readOnly) {
      log("phase", "Phase 2b: Generating business workflows + advanced generator suites")
      const dataGen = options.dataGenerator ?? new TestDataGenerator(42)
      const workflowSuite: GeneratedWorkflowSuite = generateBusinessWorkflows(discovery, {
        platform: driver.platform,
        dataGenerator: dataGen,
        appId,
        disposableEnv: options.disposableEnv ?? true,
        rootNode: workflowScreen.root,
      })
      // A case built from what that screen shows has to start there. Each one starts the
      // application afresh and, when the screen is not its first one, opens it through a control
      // that was observed to lead there; otherwise it would run on whatever screen came before.
      const openWorkflowScreen =
        workflowScreen.app.location !== initialObs.app.location ? openScreenStep(observedScreens, workflowScreen) : undefined
      const workflowCases = workflowSuite.allCases.map(testCase =>
        TestCase.parse({
          ...testCase,
          setup: { ...testCase.setup, launch: true },
          steps: [...(openWorkflowScreen ? [openWorkflowScreen] : []), ...testCase.steps],
        }),
      )

      const provenanced: ProvenancedTestCase[] = [
        ...workflowCases.map(testCase => ({
          testCase,
          source: "workflow" as const,
          rationale: "Business workflow generator",
        })),
      ]

      const stateful = generateStatefulSuite(knowledge)
      const advanced = buildAdvancedGeneratedCases({
        knowledge,
        observation: initialObs,
        platform: driver.platform,
        includeMetamorphic: true,
        includeProperty: true,
        includeStateful: stateful.length > 0,
        statefulCases: stateful,
      })
      provenanced.push(...advanced)

      // Observation-grounded cases (resource-id / testId first) from all discovered screens.
      const grounded = generateObservationGroundedCases({
        observations: observedScreens,
        platform: driver.platform,
        maxCases: Math.min(12, Math.max(4, budgets.maxTestCases)),
      })
      provenanced.push(...grounded)
      log("info", `Observation-grounded cases: ${grounded.length}`)

      for (const item of provenanced) {
        generatedCases.push(item.testCase)
        generatedTestSources.push({ key: item.testCase.key, source: item.source, rationale: item.rationale })
      }
      log("info", `Generated ${generatedCases.length} candidate cases (collection+workflow+advanced)`)

      // screen oracles first. A defect one of them finds gets a case of its own here,
      // before the quality gates, so that case is admitted, scheduled and executed like any other.
      // run business oracles across multi-screen observations (evidence-backed only)
      if (multiScreenResult?.observations?.length) {
        for (const screenObs of multiScreenResult.observations) {
          try {
            for (const o of runBusinessOracles({ observation: screenObs })) {
              businessOracleResults.push(o)
              if (o.defect && !allDiscoveredDefects.some(d => d.kind === o.defect!.kind && d.title === o.defect!.title)) {
                allDiscoveredDefects.push(o.defect)
                log("defect", `[ORACLE] ${o.title}`, o)
              }
            }
          } catch (err) {
            log("info", `Screen oracle note: ${String(err)}`)
          }
        }
      }

      // A defect a screen oracle found has no failing case to show for it. Give it one — open the
      // screen and assert what the oracle checked — so it is reproduced in this session and kept,
      // exported, as a regression.
      const oracleRegressions = new Map<string, TestCase>()
      for (const oracle of businessOracleResults) {
        const defect = oracle.defect
        const header = defect?.evidence.targetLabel
        const location = defect?.evidence.location ?? ""
        if (oracle.kind !== "sort_order" || !defect || !header || oracleRegressions.has(`${location}|${header}`)) continue
        const order = declaredSortOrder({ id: "header", role: "columnheader", name: header, enabled: true, children: [] })
        if (!order) continue
        const screen = observedScreens.find(observation => observation.app.location === location)
        const open = screen && location !== initialObs.app.location ? openScreenStep(observedScreens, screen) : undefined
        oracleRegressions.set(`${location}|${header}`, TestCase.parse({
          key: `REG-SORT-${oracleRegressions.size + 1}`,
          title: `Regression: ${defect.title}`,
          platforms: [driver.platform],
          tags: ["regression", "sorting", "grounded", "generated"],
          setup: { launch: true },
          steps: [
            ...(open ? [open] : []),
            { action: `Read the column "${header}" and check its order`, do: { type: "wait", ms: 300 }, expect: [{ kind: "columnSorted", header, order }] },
          ],
          invariants: [{ kind: "noCrash" }],
          source: "heuristic",
        }))
      }
      for (const testCase of oracleRegressions.values()) {
        generatedCases.push(testCase)
        generatedTestSources.push({ key: testCase.key, source: "observation", rationale: "Regression of a defect a screen oracle found" })
      }
      log("info", `Regression cases for oracle findings: ${oracleRegressions.size}`)
    }

    // Quality gates before execution. Cases built from a screen other than the workflow one
    // (collection cases: a listing) are read against that screen.
    const gateScreen = collectionOnly ? initialObs : workflowScreen
    const gateOptions: Parameters<typeof admitGeneratedCases>[1] = {
      observation: gateScreen,
      knowledge,
      allowDestructive: options.allowDestructive,
      disposableEnv: options.disposableEnv ?? true,
      groundingFor: testCase => collectionRun?.grounding(testCase.key),
    }
    log("info", `Quality gates read the screen ${gateScreen.app.location}`)
    const gated = admitGeneratedCases(generatedCases, gateOptions)
    log("info", `Quality gate: admitted=${gated.admitted.length} skipped=${gated.skipped.length}`)
    // A collection case the gate left out is worth saying out loud: its targets were read from
    // a live screen, so a skip names the gate's reason for not trusting them.
    for (const skipped of gated.skipped.filter(item => generatedCases.find(testCase => testCase.key === item.key)?.tags.includes("collection"))) {
      log("info", `Collection case [${skipped.key}] not admitted: ${skipped.reasons.join("; ")}`)
    }
    // Generated cases the agent could not make runnable on the live UI. The feature was there to
    // test and no case reached it, so they are not "not applicable": the objective is not done.
    const ungroundedCaseKeys = gated.skipped
      .filter(skipped => skipped.reasons.some(reason => /ungrounded targets do not resolve/.test(reason)))
      .map(skipped => skipped.key)

    // budget-aware schedule — high-value grounded cases first, reserve wrap-up time.
    const resumed = acceptedCheckpoint ? pendingCasesFromCheckpoint(acceptedCheckpoint, gated.admitted) : null
    // A probe proves a collection's way in and releases the rest of that collection. One that
    // completed before an interruption runs again when its collection still has records to
    // verify, so the rest of that collection is not lost with it.
    const pendingProbes = resumed
      ? gated.admitted.filter(testCase => testCase.key.endsWith("-PROBE") && resumed.alreadyCompleted.includes(testCase.key))
      : []
    const admittedForSchedule = resumed ? [...resumed.pending, ...pendingProbes] : gated.admitted
    if (resumed) {
      log(
        "info",
        `Resuming: ${resumed.alreadyCompleted.length} completed cases skipped, ${admittedForSchedule.length} pending${pendingProbes.length ? ` (${pendingProbes.length} probe(s) of unfinished collections run again)` : ""}`,
      )
    }

    const schedulePlan: SchedulePlan = buildSchedule(admittedForSchedule, parsed, {
      maxRuntimeMs: budgets.maxRuntimeMs,
      maxActions: budgets.maxActions,
      maxTestCases: budgets.maxTestCases,
      elapsedMs: Date.now() - startTime,
      actionsUsed,
      reserveFraction: 0.12,
      reserveMs: 8_000,
    })
    sessionSchedule = {
      queued: schedulePlan.queue.length,
      deferred: schedulePlan.deferred.length,
      reserveMs: schedulePlan.reserveMs,
      deferredReasons: schedulePlan.deferred
        .filter(d => d.skipReason)
        .slice(0, 40)
        .map(d => ({ key: d.testCase.key, reason: d.skipReason! })),
    }
    log(
      "info",
      `Scheduler: queue=${schedulePlan.queue.length} deferred=${schedulePlan.deferred.length} reserveMs=${schedulePlan.reserveMs}`,
      sessionSchedule,
    )
    if (
      schedulePlan.deferred.some(d => /maxTestCases/i.test(d.skipReason ?? "")) &&
      schedulePlan.queue.length >= budgets.maxTestCases
    ) {
      // Admitted work remains after the case cap — record explicitly.
      stoppingReason = "budget_exhausted_cases"
    }
    if (schedulePlan.queue.length === 0 && schedulePlan.deferred.length > 0 && !stoppingReason.startsWith("budget_exhausted")) {
      // The scheduler could not fit any admitted case. Say which budget ran out; reporting
      // "partial_objectives" leaves the user guessing what to raise or wait for.
      const reasons = schedulePlan.deferred.map(d => d.skipReason ?? "")
      if (reasons.some(reason => /Insufficient remaining time/i.test(reason))) stoppingReason = "budget_exhausted_time"
      else if (reasons.some(reason => /Insufficient remaining actions/i.test(reason))) stoppingReason = "budget_exhausted_actions"
    }

    // The live queue. Cases a verified probe releases join it here, so every checkpoint and the
    // final report see them without bookkeeping of their own.
    const candidateCases = schedulePlan.queue.map(item => item.testCase)
    const caseCheckpointDb = join(artifactDir, "case-checkpoints.sqlite")
    let llmCallsUsed = 0
    // The call and cost limits bound LLM spending. Without a model no case can spend either, so
    // they do not apply — a limit of 0 must not stop a session that was never going to pay.
    const llmBudgetApplies = Boolean(options.tiers)

    generatorStats = {
      generated: generatedCases.length,
      admitted: gated.admitted.length,
      skipped: gated.skipped.length + schedulePlan.deferred.length,
      executed: 0,
      passed: 0,
      failed: 0,
      incomplete: 0,
      skippedReasons: [
        ...gated.skipped.slice(0, 20),
        ...schedulePlan.deferred.slice(0, 20).map(d => ({ key: d.testCase.key, reasons: [d.skipReason ?? "deferred"] })),
      ],
    }

    const checkpointFile = checkpointPathFor(artifactDir)
    sessionCheckpointPath = checkpointFile
    const writeCheckpoint = (extra?: Partial<AutonomousSessionCheckpoint>) => {
      const completedKeys = [...new Set([...priorCompletedKeys, ...executedCases.filter(c => !notCompletedKeys.has(c.key)).map(c => c.key)])]
      const admittedNow = [...candidateCases, ...schedulePlan.deferred.map(d => d.testCase)]
      const pendingKeys = admittedNow.map(c => c.key).filter(k => !completedKeys.includes(k))
      saveAutonomousCheckpoint(checkpointFile, {
        version: 1,
        sessionId,
        appId,
        platform: driver.platform,
        objective: parsed.raw,
        targetIdentity: {
          packageName: options.target && "packageName" in options.target ? options.target.packageName : undefined,
          baseUrl: options.target && "baseUrl" in options.target ? options.target.baseUrl : undefined,
          serial: options.target && "serial" in options.target ? options.target.serial : undefined,
          screenBridgeUrl: options.target && "screenBridgeUrl" in options.target ? options.target.screenBridgeUrl : undefined,
        },
        startedAt,
        updatedAt: new Date().toISOString(),
        subgoals,
        completedCaseKeys: completedKeys,
        pendingCaseKeys: pendingKeys,
        caseProgress: [
          ...priorCaseProgress.filter(p => priorCompletedKeys.includes(p.key) && !executedCases.some(c => c.key === p.key)),
          ...executedCases.map(c => {
            const report = runReports.find(r => r.caseKey === c.key || r.title === c.title)
            return {
              key: c.key,
              status: (report?.status === "passed"
                ? "passed"
                : report?.status === "failed"
                  ? "failed"
                  : "incomplete") as AutonomousSessionCheckpoint["caseProgress"][number]["status"],
              summary: report?.summary,
            }
          }),
          ...schedulePlan.deferred.map(d => ({
            key: d.testCase.key,
            status: "skipped" as const,
            skipReason: d.skipReason,
          })),
        ],
        pendingCases: admittedNow.filter(c => !completedKeys.includes(c.key)),
        budget: {
          maxRuntimeMs: budgets.maxRuntimeMs,
          maxActions: budgets.maxActions,
          maxTestCases: budgets.maxTestCases,
          actionsUsed,
          elapsedMs: Date.now() - startTime,
        },
        defectFingerprints: [...new Set(allDiscoveredDefects.map(d => `${d.kind}|${d.title}`))],
        collectionRecords: collectionRecordsNow(),
        // "all_objectives_completed" is only the placeholder a running session starts with; a
        // checkpoint written mid-run has not stopped and must not claim a completion reason.
        stoppingReason: stoppingReason === "all_objectives_completed" ? undefined : stoppingReason,
        ...extra,
      })
      resumeAvailable = true
    }

    log("phase", `Phase 3: Autonomous execution of ${candidateCases.length} scheduled test cases`)
    for (let cursor = 0; cursor < candidateCases.length; cursor++) {
      const testCase = candidateCases[cursor]!
      const elapsedMs = Date.now() - startTime
      const scheduledMeta = schedulePlan.queue.find(q => q.testCase.key === testCase.key)
      if (executedCases.length >= budgets.maxTestCases) {
        // Only cases released after scheduling can reach this: the scheduler caps its own queue.
        stoppingReason = "budget_exhausted_cases"
        log("budget", `Case budget of ${budgets.maxTestCases} reached before [${testCase.key}]`)
        writeCheckpoint({ stoppingReason })
        break
      }
      const gate = canStartNextCase({
        elapsedMs,
        actionsUsed,
        maxRuntimeMs: budgets.maxRuntimeMs,
        maxActions: budgets.maxActions,
        nextEstimatedMs: scheduledMeta?.estimatedDurationMs ?? 15_000,
        reserveMs: schedulePlan.reserveMs,
      })
      if (!gate.ok) {
        stoppingReason = actionsUsed >= budgets.maxActions ? "budget_exhausted_actions" : "budget_exhausted_time"
        log("budget", `Stopping before [${testCase.key}]: ${gate.reason}`)
        writeCheckpoint({ stoppingReason })
        break
      }
      if (llmBudgetApplies && llmCallsUsed >= budgets.maxLlmCalls) {
        stoppingReason = "budget_exhausted_llm_calls"
        log("budget", `LLM call budget of ${budgets.maxLlmCalls} reached before [${testCase.key}]`)
        writeCheckpoint({ stoppingReason })
        break
      }
      if (llmBudgetApplies && costUsedUsd >= budgets.maxCostUsd) {
        stoppingReason = "budget_exhausted_cost"
        log("budget", `Cost budget of $${budgets.maxCostUsd.toFixed(2)} reached before [${testCase.key}]`)
        writeCheckpoint({ stoppingReason })
        break
      }

      log("test-start", `Running [${testCase.key}] ${testCase.title}`)
      executedCases.push(testCase)
      const ir = compileCase(testCase)

      const report = await runCase({
        ir,
        driver,
        appId,
        runId: `${sessionId}:${testCase.key}`,
        externalDriver: true,
        mode: options.allowDestructive ? "auto" : "review-destructive",
        allowDestructive: options.allowDestructive,
        readOnly: parsed.readOnly,
        human: options.human,
        tiers: options.tiers,
        skills: options.skills,
        maxAttempts: wantsCollections ? Math.max(budgets.maxRecoveryAttempts, 6) : budgets.maxRecoveryAttempts,
        checkpointPath: caseCheckpointDb,
        onEvent: event => {
          if (event.type === "action") actionsUsed++
        },
      })
      runReports.push(report)
      writeCaseReport(report)
      llmCallsUsed += report.metrics?.llmCalls ?? 0
      costUsedUsd += report.metrics?.estimatedCostUsd ?? 0
      if (generatorStats) {
        generatorStats.executed++
        if (report.status === "passed") generatorStats.passed++
        else if (report.status === "failed") generatorStats.failed++
        else generatorStats.incomplete++
      }
      log("test-end", `Finished [${testCase.key}]: ${report.status} (${report.summary})`)
      // A case that errored, or whose app launch failed, did not test the application. It stays
      // pending for the next resume. If the driver itself is gone, running the rest is pointless:
      // stop with an explicit reason rather than marking every remaining case as executed.
      const didNotTest =
        report.status === "error" ||
        /launch failed:|WebDriver not started|Target page, context or browser has been closed/i.test(report.summary)
      if (didNotTest) {
        notCompletedKeys.add(testCase.key)
        let timer: NodeJS.Timeout | undefined
        try {
          await Promise.race([
            driver.observe(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error("driver health check timed out")), 10_000)
              timer.unref?.()
            }),
          ])
        } catch {
          stoppingReason = "driver_lost"
          log("info", `Driver is no longer available after [${testCase.key}]: stopping with the remaining cases pending`)
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
      writeCheckpoint()
      if (stoppingReason === "driver_lost") break

      // What became of the records this case opened. A record the agent could not reach, tell
      // apart or open is the agent's limitation: no defect is read out of what it then saw, and
      // the failure is not investigated as the application's.
      const unverified = collectionRun
        ? collectionRun.caseOutcomes(testCase.key, report).filter(outcome => outcome.status !== "detail_verified")
        : []
      const agentLimitation = unverified.length > 0 && unverified.every(outcome => !outcome.possibleApplicationDefect)
      // A collection case opens records, checks their details, goes back and searches. Its
      // failures are accounted for by the collection taxonomy above; generic transition mining
      // would take the agent's own navigation (a tab already selected) for an application fault.
      const collectionCase = testCase.tags.includes("collection")
      if (unverified.length) {
        log("info", `[${testCase.key}] ${unverified.map(outcome => `"${outcome.title.slice(0, 50)}": ${outcome.failure ?? outcome.status} — ${outcome.evidence[0] ?? ""}`).join("; ")}`)
      }
      if (collectionCase && collectionRun && unverified.some(outcome => outcome.possibleApplicationDefect)) {
        const planned = collectionRun.planned(testCase.key)
        if (planned) {
          for (const [recordIndex, plannedRecord] of planned.plan.records.entries()) {
            const outcome = unverified.find(item => item.recordKey === plannedRecord.recordKey)
            const record = planned.site.collection.records.find(item => item.recordKey === plannedRecord.recordKey)
            if (!outcome || !record) continue
            const candidate = candidateFromCollectionFailure({
              site: planned.site,
              record,
              plan: planned.plan,
              recordIndex,
              outcome,
              report,
            })
            if (!candidate) continue
            const fingerprint = candidateFingerprint(candidate)
            if (collectionCandidates.some(existing => candidateFingerprint(existing) === fingerprint)) {
              log("info", `[${testCase.key}] collection contradiction for "${candidate.title.slice(0, 40)}" was already recorded`)
              continue
            }
            const budgetLeft = actionsUsed < budgets.maxActions - 6 && Date.now() - startTime < budgets.maxRuntimeMs - 8_000
            const investigated = budgetLeft && candidate.classification === "SUSPECTED"
              ? await reproduceCollectionCandidate({
                  candidate,
                  testCase,
                  site: planned.site,
                  record,
                  plan: planned.plan,
                  recordIndex,
                  driver,
                  appId,
                  readOnly: parsed.readOnly,
                  attempts: 2,
                })
              : { ...candidate, classification: candidate.classification === "SUSPECTED" ? "INCONCLUSIVE" as const : candidate.classification, evidence: [...candidate.evidence, budgetLeft ? "reproduction skipped" : "reproduction skipped: budget reserve"] }
            if (investigated.reproductionAttempts) actionsUsed += investigated.reproductionAttempts * Math.max(1, testCase.steps.length)
            collectionCandidates.push(investigated)
            const baseUrl = (options.target as { baseUrl?: string } | undefined)?.baseUrl || appId
            const investigation = investigationFromCandidate({
              candidate: investigated,
              testCase,
              baseUrl,
              platform: driver.platform,
            })
            investigations.push(investigation)
            if (investigation.playwrightScript) {
              const regressionDir = join(artifactDir, "regressions")
              mkdirSync(regressionDir, { recursive: true })
              writeFileSync(join(regressionDir, `${investigation.regressionCase?.key ?? testCase.key}.spec.ts`), investigation.playwrightScript)
            }
            const finding = findingFromCandidate(investigated, report.steps.at(-1)?.postObservation?.app.location ?? appId)
            if (finding && !admittedCandidateKeys.has(fingerprint)) {
              admittedCandidateKeys.add(fingerprint)
              investigated.findingId = finding.id
              investigated.regressionKey = investigation.regressionCase?.key
              allDiscoveredDefects.push(finding)
              log("defect", `[${finding.status.toUpperCase()} DEFECT] ${finding.title}`, finding)
            } else {
              log("info", `[${testCase.key}] collection candidate "${investigated.title.slice(0, 40)}" stayed ${investigated.classification}; not admitted as a product defect`)
            }
          }
        }
      }

      // A collection probe that verified its record releases the rest of its collection, built on
      // what that detail repeated. The cases queue behind the probes still to run and ahead of
      // everything else: one collection passing must not starve the others.
      if (collectionRun) {
        const followUps = collectionRun.afterCase(testCase.key, report)
        if (followUps.length) {
          const admitted = admitGeneratedCases(followUps.map(item => item.provenance.testCase), gateOptions)
          for (const item of followUps) {
            generatedCases.push(item.provenance.testCase)
            generatedTestSources.push({ key: item.provenance.testCase.key, source: item.provenance.source, rationale: item.provenance.rationale })
          }
          let insertion = cursor
          for (let index = cursor + 1; index < candidateCases.length; index++) {
            if (candidateCases[index]!.tags.includes("collection")) insertion = index
          }
          candidateCases.splice(insertion + 1, 0, ...admitted.admitted)
          if (generatorStats) {
            generatorStats.generated += followUps.length
            generatorStats.admitted += admitted.admitted.length
            generatorStats.skipped += admitted.skipped.length
            generatorStats.skippedReasons.push(...admitted.skipped.slice(0, 10))
          }
          if (sessionSchedule) sessionSchedule.queued += admitted.admitted.length
          log(
            "info",
            `[${testCase.key}] verified its record: ${admitted.admitted.length} more case(s) queued for this collection${admitted.skipped.length ? ` (${admitted.skipped.length} not admitted)` : ""}`,
          )
        }
      }

      // Assertion failures on arithmetic / business-rule cases → confirmed defects
      if (
        report.status === "failed" &&
        testCase.tags.some(t => /arithmetic|business-rule|defect-sensitive/i.test(t))
      ) {
        const failedAssert = report.steps
          .flatMap(s => s.assertions ?? [])
          .find(a => a.status === "fail")
        const post = report.steps[report.steps.length - 1]?.postObservation
        const defect: DiscoveredDefect = {
          id: randomUUID(),
          kind: "incorrect_calculation",
          status: "confirmed",
          title: `Business assertion failed in ${testCase.key}: ${testCase.title}`,
          severity: "high",
          confidence: 0.9,
          description: failedAssert?.detail ?? report.summary,
          evidence: {
            action: report.steps[report.steps.length - 1]?.actionSummary,
            location: post?.app.location ?? appId,
            preSignature: report.steps[report.steps.length - 1]?.preObservation?.signature,
            postSignature: post?.signature,
            context: `case=${testCase.key}; ${failedAssert?.detail ?? report.summary}`,
          },
        }
        if (!allDiscoveredDefects.some(d => d.kind === defect.kind && d.title === defect.title)) {
          allDiscoveredDefects.push(
            enrichDefect(defect, {
              caseKey: testCase.key,
              stepIndex: Math.max(0, report.steps.length - 1),
            }),
          )
          log("defect", `[CONFIRMED DEFECT] ${defect.title}`, defect)
        }
      }

      // business oracles on final step observation when relevant
      const lastStep = report.steps[report.steps.length - 1]
      if (lastStep?.postObservation && !agentLimitation && !collectionCase) {
        try {
          const oracleBatch = runBusinessOracles({
            observation: lastStep.postObservation,
            priorObservation: lastStep.preObservation,
            requiredFields: testCase.tags.includes("negative") || testCase.tags.includes("boundary")
              ? ["required"]
              : undefined,
          })
          for (const o of oracleBatch) {
            businessOracleResults.push(o)
            if (o.defect && !allDiscoveredDefects.some(d => d.title === o.defect!.title && d.kind === o.defect!.kind)) {
              allDiscoveredDefects.push(enrichDefect(o.defect, {
                caseKey: testCase.key,
                stepIndex: lastStep.index,
                action: lastStep.actionSummary,
              }))
            }
          }
          // Temporal check when async-tagged
          if (testCase.tags.includes("async") && lastStep.preObservation) {
            const temporal = evaluateTemporalCorrectness({
              earlyObs: lastStep.preObservation,
              lateObs: lastStep.postObservation,
              mustNotRegressFrom: "Confirmed",
            })
            businessOracleResults.push(temporal)
            if (temporal.defect) allDiscoveredDefects.push(temporal.defect)
          }
        } catch (err) {
          log("info", `Business oracle note: ${String(err)}`)
        }
      }

      // Per-step defect analysis using observations captured by the graph. Skipped when the
      // agent, not the application, is why the case fell short: the screens it then saw are not
      // evidence of the application's behaviour.
      for (const step of agentLimitation || collectionCase ? [] : report.steps) {
        if (!step.action) continue
        const preObs = step.preObservation
        const postObs = step.postObservation
        if (!preObs || !postObs) continue
        // Validation can only be bypassed by a step that sends invalid input and says so, by
        // expecting a field to be rejected. Typing a value proves nothing — the form has not been
        // asked to accept anything — and a rejection the step did observe is not a bypass.
        const rejectionChecks = (step.assertions ?? []).filter(assertion => assertion.assertion.kind === "fieldInvalid")
        const transitionDefects = detectDefectsInTransition({
          action: step.action,
          preObs,
          postObs,
          intendedFieldInvalid: rejectionChecks.length > 0 && !rejectionChecks.some(assertion => assertion.status === "pass"),
          expectedOutcome: testCase.tags.includes("persistence")
            ? "persistence"
            : testCase.tags.includes("filter")
              ? "filter"
              : undefined,
        })
        for (const defect of transitionDefects) {
          const enriched = enrichDefect(defect, {
            caseKey: testCase.key,
            stepIndex: step.index,
            action: step.actionSummary,
          })
          if (!allDiscoveredDefects.some(d => d.kind === enriched.kind && d.title === enriched.title && d.evidence.context === enriched.evidence.context)) {
            allDiscoveredDefects.push(enriched)
            log("defect", `[${enriched.status.toUpperCase()} DEFECT] ${enriched.title}`, enriched)
          }
        }

        // Persistence / oracle disagreement checks when CRUD tags present and evidence exists.
        if (testCase.tags.some(t => ["create", "crud", "persistence", "update"].includes(t))) {
          try {
            const expectedValues: Record<string, string> = {}
            for (const [key, value] of Object.entries(typeof testCase.steps[0]?.data === "object" ? testCase.steps[0].data ?? {} : {})) {
              expectedValues[key] = String(value)
            }
            if (Object.keys(expectedValues).length === 0 && step.action.type === "typeText" && step.action.text && step.action.text !== "[REDACTED]") {
              expectedValues.value = step.action.text
            }
            if (Object.keys(expectedValues).length > 0) {
              const persistence = verifyPersistenceAcrossLevels({
                recordKey: testCase.key,
                expectedValues,
                immediateObs: postObs,
                apiResponse: postObs.signals.networkActivity.find(e => e.method === "POST" || e.method === "PUT"),
              })
              if (!persistence.isDurablyPersisted && persistence.levels.immediate_ui.achieved && postObs.signals.networkActivity.length > 0) {
                const defect: DiscoveredDefect = {
                  id: randomUUID(),
                  kind: "silent_persistence_failure",
                  status: "suspected",
                  title: `Persistence not confirmed beyond UI for ${testCase.key}`,
                  severity: "medium",
                  confidence: 0.6,
                  description: `Highest persistence level: ${persistence.highestLevelAchieved}. Durable backend confirmation absent.`,
                  evidence: {
                    action: step.actionSummary,
                    location: postObs.app.location,
                    context: `case=${testCase.key}; step=${step.index}; level=${persistence.highestLevelAchieved}`,
                  },
                }
                allDiscoveredDefects.push(defect)
              }
            }
          } catch (err) {
            log("info", `Persistence oracle note: ${String(err)}`)
          }

          try {
            for (const d of detectOracleDisagreements({
              action: step.action,
              postObs,
              networkActivity: postObs.signals.networkActivity,
            })) {
              allDiscoveredDefects.push(
                enrichDefect(d, { caseKey: testCase.key, stepIndex: step.index, action: step.actionSummary }),
              )
            }
          } catch {
            /* optional */
          }
        }
      }

      const failedStepIndex = report.steps.findIndex(s => s.status === "failed" || s.status === "environment_error")
      if (collectionCase && (failedStepIndex >= 0 || report.status === "failed")) {
        log("info", `[${testCase.key}] collection outcome classified: ${unverified.map(outcome => `${outcome.title.slice(0, 40)}=${outcome.failure ?? outcome.status}${outcome.possibleApplicationDefect ? " (possible application defect)" : ""}`).join("; ") || "no unverified record"}; generic transition mining skipped`)
      } else if (agentLimitation && (failedStepIndex >= 0 || report.status === "failed")) {
        log("info", `[${testCase.key}] not investigated as a defect: ${unverified.map(outcome => outcome.failure).join(", ")} is the agent's limitation, not the application's`)
      } else if (failedStepIndex >= 0 || report.status === "failed") {
        const failedStep = failedStepIndex >= 0 ? report.steps[failedStepIndex]! : report.steps[report.steps.length - 1]!
        log("info", `Investigating failure for [${testCase.key}] at step ${failedStep.index}`)
        try {
          const investigation = await investigateDefect({
            originalCase: testCase,
            failedStepIndex: failedStepIndex >= 0 ? failedStepIndex : 0,
            failedStep,
            signals: failedStep.postObservation?.signals ?? emptySignals(),
            driver,
            appId,
            maxReproductionAttempts: 2,
            allowDestructive: options.allowDestructive,
            readOnly: parsed.readOnly,
            minimizeSteps: true,
          })
          investigations.push(investigation)
        } catch (err) {
          log("info", `Defect investigation note: ${String(err)}`)
        }
      }
    }

    // What became of every record, and what the session may claim. A record counts as verified
    // only when a case reached its detail from the listing and asserted its name there.
    if (collectionRun && parsed.collectionTargetCount) {
      const targetCount = parsed.collectionTargetCount
      const outcomes = collectionRun.outcomes({ reports: runReports, stoppingReason })
      const verifiedNow = collectionRun.verifiedRecords({ reports: runReports, stoppingReason })
      const verifiedEarlier = outcomes.reduce((sum, outcome) => sum + outcome.verifiedEarlier, 0)
      const totalVerified = verifiedNow.length + verifiedEarlier
      const failureCounts: Partial<Record<CollectionFailure, number>> = {}
      for (const outcome of outcomes) {
        for (const record of outcome.records) {
          if (record.failure) failureCounts[record.failure] = (failureCounts[record.failure] ?? 0) + 1
        }
      }
      const failures = (Object.entries(failureCounts) as Array<[CollectionFailure, number]>)
        .sort((a, b) => b[1] - a[1])
        .map(([reason, count]) => `${reason}: ${count} record(s)`)
      const examples = outcomes
        .flatMap(outcome => outcome.records.filter(record => record.failure).slice(0, 2).map(record => `"${record.title.slice(0, 40)}" — ${record.failure}: ${record.evidence[0] ?? ""}`))
        .slice(0, 8)
      const fieldsAsserted = outcomes.reduce((sum, outcome) => sum + outcome.records.reduce((count, record) => count + record.fieldsAsserted, 0), 0)
      const verifiedNowRecords = outcomes.flatMap(outcome => outcome.records.filter(record => record.status === "detail_verified"))
      const earlierRecords = acceptedCheckpoint?.collectionRecords ?? []
      const fieldVerified =
        verifiedNowRecords.filter(record => record.fieldsAsserted > 0).length +
        earlierRecords.filter(record => (record.fieldsAsserted ?? 0) > 0).length
      const nameOnlyVerified =
        verifiedNowRecords.filter(record => record.fieldsAsserted === 0).length +
        earlierRecords.filter(record => (record.fieldsAsserted ?? 0) === 0).length
      const fieldFailures = outcomes.flatMap(outcome =>
        outcome.records.filter(record => record.failure === "ASSERTION_FAILURE" || record.failure === "DETAIL_MISMATCH"),
      )
      const csvPath = join(artifactDir, "verified-records.csv")
      // Only records whose detail was verified are exported: a listing row, an ambiguous row
      // or a row left for later is not a verified record, and is reported in `failures` instead.
      const rows: VerifiedRecord[] = outcomes.flatMap(outcome =>
        outcome.records
          .filter(record => record.status === "detail_verified" || record.evidence[0] === "verified by an earlier session")
          .map(record => ({
            recordId: `${outcome.collectionKey}#${record.recordKey}`,
            title: record.title,
            fields: {
              collection: outcome.label || outcome.kind,
              fieldsAsserted: String(record.fieldsAsserted),
            },
            sourceUrl: outcome.screen,
            listingUrl: outcome.screen,
            verificationStatus: "detail_verified" as const,
            evidence: [
              record.status === "detail_verified" ? "verified in this session" : "verified by an earlier session",
              ...record.evidence,
            ],
          })),
      )
      if (rows.length) {
        writeVerifiedRecordsCsv(csvPath, rows, ["recordId", "title", "collection", "fieldsAsserted", "sourceUrl", "listingUrl", "verificationStatus", "evidence"])
      }

      const driverGone = stoppingReason === "driver_lost"
      // Whether anything was left that a bigger budget could have reached.
      const unattempted = outcomes.some(outcome => outcome.records.some(record => record.status === "not_selected" && record.evidence[0] !== "verified by an earlier session"))
      const moreToRead = outcomes.some(outcome => outcome.pagination !== "none" || outcome.virtualized)
      const failedRecords = outcomes.some(outcome => outcome.records.some(record => record.status === "failed"))
      const allThereIs = totalVerified > 0 && !unattempted && !moreToRead && !failedRecords
      const status: CollectionProgressReport["status"] =
        totalVerified >= targetCount || allThereIs
          ? "COMPLETED"
          : totalVerified > 0
            ? "PARTIAL"
            : collectionSitesFound.length === 0 || outcomes.every(outcome => outcome.identifiable === 0)
              ? "BLOCKED"
              : "FAILED"
      collectionProgress = {
        targetCount,
        detailVerified: verifiedNow.length,
        verifiedEarlier,
        listingOnly: outcomes.reduce((sum, outcome) => sum + outcome.records.filter(record => record.status === "listing_only").length, 0),
        uniqueIds: new Set(outcomes.flatMap(outcome => outcome.records.map(record => `${outcome.collectionKey}|${record.recordKey}`))).size,
        status,
        paginationStrategy: [...new Set(outcomes.map(outcome => outcome.pagination))].join(", ") || undefined,
        csvPath: rows.length ? csvPath : undefined,
        checkpointPath: sessionCheckpointPath,
        failures: [...failures, ...examples],
        failureCounts,
        resumeAvailable: false,
        screensSearched,
        recordsObserved: outcomes.reduce((sum, outcome) => sum + outcome.recordsObserved, 0),
        identifiable: outcomes.reduce((sum, outcome) => sum + outcome.identifiable, 0),
        ambiguous: outcomes.reduce((sum, outcome) => sum + outcome.ambiguous, 0),
        selected: outcomes.reduce((sum, outcome) => sum + outcome.selected, 0),
        fieldsAsserted,
        fieldVerified,
        nameOnlyVerified,
        collections: outcomes,
        defectCandidates: collectionCandidates,
      }
      const detailProgress = allThereIs && totalVerified < targetCount
        ? `${totalVerified}/${targetCount} — every record the listings show that can be opened was verified; the target is more than there is`
        : `${totalVerified}/${targetCount}`
      const why = [...failures, ...examples].join("; ")
      log(
        "phase",
        `Collections: ${verifiedNow.length} verified in this session, ${verifiedEarlier} earlier, of ${targetCount} — ${status}${failures.length ? ` (${failures.join(", ")})` : ""}`,
      )
      subgoals = updateSubgoal(subgoals, "inspect-details", {
        status: totalVerified >= targetCount || allThereIs ? "COMPLETED" : driverGone ? "BLOCKED" : totalVerified > 0 ? "PARTIAL" : "FAILED",
        progress: detailProgress,
        progressCurrent: totalVerified,
        progressTarget: targetCount,
        evidence: [
          ...outcomes.flatMap(outcome =>
            outcome.records.filter(record => record.status === "detail_verified").slice(0, 3).map(record => `${outcome.label || outcome.kind}: ${record.title.slice(0, 60)} — ${record.evidence[0] ?? ""}`),
          ),
          ...examples,
        ].slice(0, 12),
        blockerReason: totalVerified >= targetCount || allThereIs ? undefined : driverGone ? "the driver was lost before the records could be verified" : why || undefined,
      })
      // Fields are verified where a detail repeats values its listing shows. A record whose
      // destination shows its name and nothing else it was listed with is verified by name only,
      // and is counted as such — never as a detail whose fields were checked.
      const verifiedWithFields = fieldVerified
      const verifiedByNameOnly = nameOnlyVerified
      subgoals = updateSubgoal(
        subgoals,
        "verify-fields",
        fieldFailures.length
          ? {
              status: "FAILED",
              progress: `${fieldFailures.length} detail(s) did not show what their listing does`,
              blockerReason: fieldFailures.slice(0, 4).map(record => `${record.title.slice(0, 40)}: ${record.evidence[0] ?? ""}`).join("; "),
              evidence: fieldFailures.slice(0, 6).map(record => `${record.failure}: ${record.evidence.join(" | ")}`),
            }
          : verifiedWithFields > 0 && verifiedByNameOnly === 0
            ? { status: "COMPLETED", progress: `${fieldsAsserted} listing value(s) asserted on details and found there`, blockerReason: undefined }
            : totalVerified > 0
              ? {
                  status: "PARTIAL",
                  progress:
                    verifiedWithFields > 0
                      ? `${fieldsAsserted} listing value(s) asserted on ${verifiedWithFields} of ${verifiedWithFields + verifiedByNameOnly} verified record(s); ${verifiedByNameOnly} verified by name only (their destination repeats no listing value)`
                      : "names verified on details; no listing value was found repeated on a detail to assert",
                  blockerReason:
                    verifiedWithFields > 0
                      ? `${verifiedByNameOnly} verified record(s) had no listing value repeated on their destination to assert`
                      : "the details repeat nothing the listings show besides the name",
                }
              : {
                  status: driverGone ? "BLOCKED" : "FAILED",
                  progress: "0 details verified",
                  blockerReason: driverGone ? "the driver was lost before the records could be verified" : why || undefined,
                },
      )
      subgoals = updateSubgoal(subgoals, "export-csv", {
        status: rows.length ? "COMPLETED" : "SKIPPED",
        progress: `${rows.length} row(s)`,
        evidence: rows.length ? [csvPath] : [],
      })
      subgoals = updateSubgoal(subgoals, "report-completion", {
        status: driverGone ? "PARTIAL" : "COMPLETED",
        progress: `${detailProgress} — ${status}`,
      })
      if (totalVerified < targetCount && !allThereIs) {
        if (status === "BLOCKED") stoppingReason = "blocked"
        else if (!stoppingReason.startsWith("budget_exhausted") && stoppingReason !== "driver_lost") {
          stoppingReason = "partial_objectives"
        }
      }
    }
    // Admitted cases this session did not finish: a budget stop, or the scheduler's deferral. Kept
    // in the final checkpoint so a later resume knows what is still outstanding.
    {
      const completedSoFar = new Set([...priorCompletedKeys, ...executedCases.filter(c => !notCompletedKeys.has(c.key)).map(c => c.key)])
      remainingAdmittedCases = [...candidateCases, ...schedulePlan.deferred.map(d => d.testCase)].filter(c => !completedSoFar.has(c.key))
    }

    // Queued cases a budget stop left unexecuted. While any remain, "test the workflows" is not
    // done. Cases deferred under the user's own case cap are reported but not counted against the
    // objective: the cap is the scope the user set for this session.
    const testedCount = executedCases.filter(c => !notCompletedKeys.has(c.key)).length
    const queuedNotRun = candidateCases.length - testedCount
    const notGrounded = ungroundedCaseKeys.length > 0 ? `, ${ungroundedCaseKeys.length} could not be grounded on the live UI` : ""
    subgoals = updateSubgoal(subgoals, "execute-workflows", {
      status: testedCount > 0 && queuedNotRun === 0 && ungroundedCaseKeys.length === 0 ? "COMPLETED" : "PARTIAL",
      progress: `${testedCount} executed${queuedNotRun > 0 ? `, ${queuedNotRun} not run (${stoppingReason})` : ""}${notGrounded}${schedulePlan.deferred.length > 0 ? `, ${schedulePlan.deferred.length} deferred by the scheduler` : ""}`,
      evidence: executedCases.filter(c => !notCompletedKeys.has(c.key)).slice(0, 10).map(c => c.key),
      ...(queuedNotRun > 0
        ? { blockerReason: `${queuedNotRun} scheduled case(s) were not run: ${stoppingReason}` }
        : ungroundedCaseKeys.length > 0
          ? { blockerReason: `${ungroundedCaseKeys.length} generated case(s) could not be grounded on the live UI: ${ungroundedCaseKeys.slice(0, 8).join(", ")}` }
          : {}),
    })
    subgoals = updateSubgoal(subgoals, "detect-defects", {
      status: testedCount > 0 || allDiscoveredDefects.length > 0 ? "COMPLETED" : "PARTIAL",
      progress: `${allDiscoveredDefects.length} defects${testedCount === 0 ? " (no case executed, so no transition was analysed)" : ""}`,
    })
    if (parsed.kinds.includes("verify_business_rule")) {
      subgoals = updateSubgoal(subgoals, "persistence-oracles", {
        status: "COMPLETED",
        evidence: ["persistence/cross-view oracles invoked when CRUD tags present"],
      })
    }
  }

  // 4. Exploration (non collection-only)
  let exploredScreens: ExploredScreen[] = multiScreenResult
    ? multiScreenResult.screens.map(s => ({
        signature: s.signature,
        title: s.title,
        via: s.via,
        location: s.location,
        nodeCount: s.nodeCount,
        issues: [],
      }))
    : [
        {
          signature: initialObs.signature,
          title: initialObs.app.title || "Home",
          via: "launch",
          location: initialObs.app.location,
          nodeCount: initialObs.nodeCount,
          issues: [],
        },
      ]

  const exploreAlreadyDone = subgoals.some(s => s.id === "explore-screens" && s.status === "COMPLETED")
  // A read-only objective taps nothing unknown: screens were already visited by multi-screen
  // discovery through navigation entries, and exploration here would press arbitrary controls.
  if (
    !parsed.prefersCollectionOnly &&
    !parsed.readOnly &&
    !exploreAlreadyDone &&
    actionsUsed < budgets.maxActions &&
    Date.now() - startTime < budgets.maxRuntimeMs - 5_000
  ) {
    log("phase", "Phase 4: Exploring unvisited screens")
    try {
      const exploreRes = await exploreApp(driver, {
        maxActions: Math.min(10, budgets.maxActions - actionsUsed),
        maxDepth: 2,
        onEvent: msg => log("info", `[Explore] ${msg}`),
      })
      exploredScreens = [exploredScreens[0]!, ...exploreRes.screens]
      actionsUsed += exploreRes.screens.length
      screensVisitedCount += exploreRes.screens.length
      subgoals = updateSubgoal(subgoals, "explore-screens", {
        status: "COMPLETED",
        progress: `${exploreRes.screens.length} screens`,
      })
    } catch (e) {
      log("info", `Exploration note: ${String(e)}`)
      subgoals = updateSubgoal(subgoals, "explore-screens", { status: "PARTIAL", blockerReason: String(e) })
    }
  } else if (!exploreAlreadyDone && subgoals.some(s => s.id === "explore-screens")) {
    // Honest: exploration skipped to protect budget / already covered by multi-screen.
    const reason =
      parsed.readOnly
        ? "read-only objective: screens visited through navigation entries only"
        : multiScreenResult && multiScreenResult.screens.length > 0
          ? "covered by multi-screen discovery"
          : "skipped to preserve budget for verification/reporting"
    subgoals = updateSubgoal(subgoals, "explore-screens", {
      status: multiScreenResult && multiScreenResult.screens.length > 0 ? "COMPLETED" : "SKIPPED",
      progress: reason,
      evidence: [reason],
    })
  }

  // 5. Coverage & exports
  const featureCoverage: Record<string, { total: number; tested: number; percent: number }> = {}
  for (const feat of discovery.features) {
    if (!featureCoverage[feat.category]) featureCoverage[feat.category] = { total: 0, tested: 0, percent: 0 }
    featureCoverage[feat.category]!.total++
    const isTested = executedCases.some(tc => caseExercisesCategory(tc, feat.category))
    if (isTested) featureCoverage[feat.category]!.tested++
  }
  for (const cat of Object.keys(featureCoverage)) {
    const entry = featureCoverage[cat]!
    entry.percent = entry.total > 0 ? Math.round((entry.tested / entry.total) * 100) : 0
  }

  const assertionsEvaluated = runReports.reduce(
    (acc, r) => acc + r.steps.reduce((a, s) => a + s.assertions.length, 0),
    0,
  )
  const screenCoverage = {
    visited: screensVisitedCount,
    known: Math.max(screensVisitedCount, knowledge.screens.length),
    percent: Math.min(100, Math.round((screensVisitedCount / Math.max(1, knowledge.screens.length)) * 100)),
  }
  const passedTests = runReports.filter(r => r.status === "passed").length
  const failedTests = runReports.filter(r => r.status === "failed").length
  const overallCoverage = Math.round(
    ((passedTests + failedTests) / Math.max(1, executedCases.length || 1)) * 100,
  )

  const functionalCoverage = calculateFunctionalCoverage({
    discoveredFeatures: discovery.features,
    executedCases,
    // Keyed by case key: coverage looks executed cases up by key, so a title here never matched.
    caseOutcomes: runReports.map(r => ({
      key: r.caseKey,
      status: (r.status === "passed" ? "pass" : r.status === "failed" ? "fail" : "error") as "pass" | "fail" | "error",
    })),
    budgetExhausted: stoppingReason.startsWith("budget_exhausted"),
    visitedScreens: exploredScreens.flatMap(screen => (screen.location ? [screen.location] : [])),
  })

  const exportedPlaywrightTests = executedCases.map(c => ({
    testKey: c.key,
    script: exportToPlaywrightScript(c, {
      baseUrl: (options.target as { baseUrl?: string } | undefined)?.baseUrl || "http://localhost:3000",
    }),
  }))
  if (parsed.kinds.includes("generate_regression") || exportedPlaywrightTests.length) {
    subgoals = updateSubgoal(subgoals, "export-regression", {
      status: exportedPlaywrightTests.length ? "COMPLETED" : "SKIPPED",
      progress: `${exportedPlaywrightTests.length} scripts`,
    })
  }

  const completion = evaluateObjectiveCompletion(subgoals)
  if (completion.overallCompleted) {
    // A session stopped by a budget, or blocked, keeps that as its reason: work may remain even
    // when every subgoal's predicate is met, and the reason is what tells the user to resume.
    if (!stoppingReason.startsWith("budget_exhausted") && stoppingReason !== "blocked" && stoppingReason !== "driver_lost") stoppingReason = "all_objectives_completed"
  } else if (stoppingReason === "all_objectives_completed") stoppingReason = "partial_objectives"

  const deduped = dedupeDiscoveredDefects(allDiscoveredDefects)
  uniqueDefectReport = deduped.unique
  defectDedupReport = {
    totalObservations: deduped.totalObservations,
    uniqueCount: deduped.uniqueCount,
    duplicateRate: deduped.duplicateRate,
  }
  const uniqueAsDiscovered = uniqueDefectsAsDiscovered(deduped.unique)
  const confirmedDefects = uniqueAsDiscovered.filter(d => d.status === "confirmed")
  const suspectedDefects = uniqueAsDiscovered.filter(d => d.status === "suspected")
  const endedAt = new Date().toISOString()
  const durationMs = Date.now() - startTime

  if (sessionCheckpointPath) {
    try {
      saveAutonomousCheckpoint(sessionCheckpointPath, {
        version: 1,
        sessionId,
        appId,
        platform: driver.platform,
        objective: parsed.raw,
        targetIdentity: {
          packageName: options.target && "packageName" in options.target ? options.target.packageName : undefined,
          baseUrl: options.target && "baseUrl" in options.target ? options.target.baseUrl : undefined,
          serial: options.target && "serial" in options.target ? options.target.serial : undefined,
          screenBridgeUrl: options.target && "screenBridgeUrl" in options.target ? options.target.screenBridgeUrl : undefined,
        },
        startedAt,
        updatedAt: endedAt,
        subgoals,
        completedCaseKeys: [...new Set([...priorCompletedKeys, ...executedCases.filter(c => !notCompletedKeys.has(c.key)).map(c => c.key)])],
        pendingCaseKeys: remainingAdmittedCases.map(c => c.key),
        caseProgress: [
          ...priorCaseProgress.filter(p => priorCompletedKeys.includes(p.key) && !executedCases.some(c => c.key === p.key)),
          ...executedCases.map(c => {
            const status = runReports.find(r => r.caseKey === c.key)?.status
            return {
              key: c.key,
              status: (status === "passed" ? "passed" : status === "failed" ? "failed" : "incomplete") as AutonomousSessionCheckpoint["caseProgress"][number]["status"],
            }
          }),
        ],
        pendingCases: remainingAdmittedCases,
        budget: {
          maxRuntimeMs: budgets.maxRuntimeMs,
          maxActions: budgets.maxActions,
          maxTestCases: budgets.maxTestCases,
          actionsUsed,
          elapsedMs: durationMs,
        },
        defectFingerprints: deduped.unique.map(u => u.fingerprint),
        collectionRecords: collectionRecordsNow(),
        collectionFindings: allDiscoveredDefects.filter(defect => defect.evidence.context?.includes("collection=")),
        stoppingReason,
      })
      resumeAvailable = stoppingReason.startsWith("budget_exhausted") || stoppingReason === "driver_lost" || completion.incompleteSubgoals.length > 0
      if (collectionProgress) collectionProgress.resumeAvailable = resumeAvailable
    } catch (err) {
      log("info", `Final checkpoint note: ${String(err)}`)
    }
  }

  const summaryParts = [
    `goal=${parsed.raw || "(default explore/workflow/defects)"}`,
    collectionProgress
      ? `collection=${collectionProgress.detailVerified}${collectionProgress.verifiedEarlier ? `+${collectionProgress.verifiedEarlier} earlier` : ""}/${collectionProgress.targetCount} detail_verified (${collectionProgress.status})`
      : null,
    multiScreenResult ? `multiScreen=${multiScreenResult.screens.length}` : null,
    generatorStats
      ? `generators=${generatorStats.executed}/${generatorStats.admitted} admitted of ${generatorStats.generated}`
      : null,
    sessionSchedule ? `schedule=${sessionSchedule.queued}q/${sessionSchedule.deferred}deferred` : null,
    `oracles=${businessOracleResults.length}`,
    `cases=${executedCases.length} (${passedTests} passed, ${failedTests} failed)`,
    `defects=${deduped.uniqueCount} unique / ${deduped.totalObservations} observations (${confirmedDefects.length} confirmed)`,
    collectionCandidates.length ? `collectionCandidates=${collectionCandidates.length}` : null,
    `objectiveCompleted=${completion.overallCompleted}`,
    `stopping=${stoppingReason}`,
  ].filter(Boolean)

  const summary = `Autonomous session for "${appId}": ${summaryParts.join("; ")}.`
  log("phase", `Session completed in ${durationMs}ms: ${summary}`)

  writeFileSync(join(artifactDir, "session-report.json"), JSON.stringify({
    sessionId, summary, subgoals, collectionProgress, stoppingReason,
    multiScreen: multiScreenResult?.summary,
    generatorStats,
    schedule: sessionSchedule,
    defectDedup: defectDedupReport,
    defects: uniqueAsDiscovered,
    collectionDefectCandidates: collectionCandidates,
    businessOracleCount: businessOracleResults.length,
    checkpointPath: sessionCheckpointPath,
  }, null, 2) + "\n")

  // Aggregate suite artifacts (single JUnit XML + index.html) over every executed case.
  let sessionArtifacts: AutonomousSessionReport["sessionArtifacts"]
  if (runReports.length > 0) {
    try {
      const suite = writeSessionReports(runReports, reportsDir)
      sessionArtifacts = { reportsDir, junit: suite.junit, index: suite.index }
      const findingLines = uniqueAsDiscovered.map(defect => `<li><b>${defect.status}</b> ${defect.title} — ${defect.description}</li>`).join("")
      const candidateLines = collectionCandidates.map(candidate => `<li>${candidate.classification}: "${candidate.title}" ${candidate.observedListingValue ?? ""} (${candidate.findingId ? "admitted" : "not admitted"})</li>`).join("")
      if (findingLines || candidateLines) {
        const { readFileSync } = await import("node:fs")
        const page = readFileSync(suite.index, "utf8")
        writeFileSync(suite.index, page.replace("</body>", `<h2>Defect findings</h2><ul>${findingLines || "<li>none admitted</li>"}</ul><h2>Collection candidates</h2><ul>${candidateLines || "<li>none</li>"}</ul></body>`))
      }
    } catch (err) {
      log("info", `Session report write failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    sessionId,
    appId,
    platform: driver.platform,
    startedAt,
    endedAt,
    durationMs,
    stoppingReason,
    goal: parsed.raw,
    goalKinds: parsed.kinds,
    subgoals,
    completedSubgoals: completion.completedSubgoals,
    incompleteSubgoals: completion.incompleteSubgoals,
    objectiveCompleted: completion.overallCompleted,
    collectionProgress,
    features: discovery.features,
    screens: exploredScreens,
    generatedCases,
    generatedTestSources,
    executedCases,
    runReports,
    defects: uniqueAsDiscovered,
    investigations,
    confirmedDefects,
    suspectedDefects,
    uniqueDefects: uniqueDefectReport,
    defectDedup: defectDedupReport,
    schedule: sessionSchedule,
    checkpointPath: sessionCheckpointPath,
    sessionArtifacts,
    coverage: {
      featureCoverage,
      screenCoverage,
      overallPercent: overallCoverage,
      featuresDiscovered: discovery.features.length,
      workflowsGenerated: generatedCases.length,
      workflowsExecuted: executedCases.length,
      assertionsEvaluated,
    },
    functionalCoverage,
    exportedPlaywrightTests,
    resumeAvailable,
    multiScreen: multiScreenResult
      ? {
          screenCount: multiScreenResult.screens.length,
          entityCount: multiScreenResult.entities.length,
          relationshipCount: multiScreenResult.relationships.length,
          summary: multiScreenResult.summary,
          screens: multiScreenResult.screens.map(s => ({
            title: s.title,
            via: s.via,
            location: s.location,
            featureCount: s.featureIds.length,
          })),
        }
      : undefined,
    generatorStats,
    businessOracles: businessOracleResults,
    qaToolWorkflow,
    budgetUsage: {
      actions: actionsUsed,
      screens: screensVisitedCount,
      testCases: executedCases.length,
      runtimeMs: durationMs,
      llmCalls: runReports.reduce((acc, r) => acc + (r.metrics?.llmCalls ?? 0), 0),
      estimatedCostUsd: costUsedUsd,
    },
    summary,
  }
}

void scoreCaseForObjective

// Silence unused import in case Observation is only used via types in some builds.
void (null as unknown as Observation)
