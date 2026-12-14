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
  generateBusinessWorkflows,
  generateObservationGroundedCases,
  generateStatefulSuite,
  TestDataGenerator,
  type DiscoveredFeature,
  type GeneratedCaseSource,
  type GeneratedWorkflowSuite,
  type ProvenancedTestCase,
} from "@uta/testgen"
import type { ModelTiers } from "@uta/llm"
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
  detectOracleDisagreements,
  verifyPersistenceAcrossLevels,
} from "../defects/networkCorrelation"
import {
  evaluateTemporalCorrectness,
  extractNumericColumn,
  runBusinessOracles,
  type BusinessOracleResult,
} from "../defects/businessOracles"
import {
  calculateFunctionalCoverage,
  type FunctionalCoverageReport,
} from "./coverageIntelligence"
import {
  runCollectionWorkflow,
  writeVerifiedRecordsCsv,
  type CollectionWorkflowResult,
  type VerifiedRecord,
} from "./collectionWorkflow"
import { buildCollectionConfigFromObservation } from "./collectionConfig"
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
  /** Directory for collection CSV / checkpoints (default: .uta/phase11). */
  artifactDir?: string
  /** Phase 13: authorized workspace for command/git/memory tool orchestration. */
  workspaceRoot?: string
  /** When set with workspaceRoot, run QA tool workflow (discover/git/tests/memory). */
  enableQaTools?: boolean
  executeWorkspaceTests?: boolean
  startAut?: { executable: string; args?: string[]; readinessUrl?: string; cwd?: string }
  /** Phase 15: authorized AUT origin for API/cross-layer testing via QA tools. */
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
  detailVerified: number
  listingOnly: number
  uniqueIds: number
  status: CollectionWorkflowResult["status"] | "NOT_RUN" | "CONFIG_FAILED"
  paginationStrategy?: string
  csvPath?: string
  checkpointPath?: string
  failures: string[]
  resumeAvailable: boolean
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
    | "blocked"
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
  /** Phase 18: deduplicated defect identities. */
  uniqueDefects?: UniqueDefect[]
  defectDedup?: { totalObservations: number; uniqueCount: number; duplicateRate: number }
  /** Phase 18: scheduler plan summary. */
  schedule?: {
    queued: number
    deferred: number
    reserveMs: number
    deferredReasons: Array<{ key: string; reason: string }>
  }
  checkpointPath?: string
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
  /** Phase 12: multi-screen application understanding. */
  multiScreen?: {
    screenCount: number
    entityCount: number
    relationshipCount: number
    summary: string
    screens: Array<{ title: string; via: string; location?: string; featureCount: number }>
  }
  /** Phase 12: generator admission stats. */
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
  /** Phase 12: business oracle evaluations. */
  businessOracles?: BusinessOracleResult[]
  /** Phase 13: multi-tool QA orchestration against workspace. */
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
 * End-to-End Zero-Script Autonomous Testing Operation (Phase 11).
 * Routes collection goals into runCollectionWorkflow, unifies advanced generators,
 * uses per-step observations for defect attribution, and reports honest completion.
 */
export async function runAutonomousTestingSession(
  options: AutonomousSessionOptions,
): Promise<AutonomousSessionReport> {
  const sessionId = randomUUID()
  const startedAt = new Date().toISOString()
  const startTime = Date.now()
  const { driver, appId } = options
  const artifactDir = options.artifactDir ?? join(".uta", "phase11", sessionId)
  mkdirSync(artifactDir, { recursive: true })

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
  let subgoals = parsed.subgoals

  const log = (type: AutonomousSessionEvent["type"], message: string, data?: unknown) => {
    if (options.onEvent) options.onEvent({ type, message, data })
  }

  log("phase", `Starting Autonomous Testing Session [${sessionId}] for app "${appId}" (${driver.platform})`)
  if (parsed.raw) log("info", `Objective: ${parsed.raw} → kinds=[${parsed.kinds.join(", ")}]`)

  let actionsUsed = 0
  let screensVisitedCount = 0
  let stoppingReason: AutonomousSessionReport["stoppingReason"] = "all_objectives_completed"
  let collectionProgress: CollectionProgressReport | undefined
  let resumeAvailable = false

  const generatedCases: TestCase[] = []
  const generatedTestSources: Array<{ key: string; source: GeneratedCaseSource; rationale: string }> = []
  const executedCases: TestCase[] = []
  const runReports: RunReport[] = []
  const allDiscoveredDefects: DiscoveredDefect[] = []
  const investigations: DefectReport[] = []

  // 1. Initial State & Observation
  log("phase", "Phase 1: Observing initial application state and discovering features")
  await driver.perform({ type: "launchApp", reset: false })
  actionsUsed++
  let initialObs = await driver.observe()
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

  // Phase 12: multi-screen discovery before generators (skip for collection-only)
  if (!parsed.prefersCollectionOnly && budgets.maxScreens > 1) {
    log("phase", "Phase 1b: Multi-screen application understanding")
    try {
      multiScreenResult = await discoverMultiScreenApplication({
        driver,
        appId,
        maxScreens: Math.min(budgets.maxScreens, 8),
        maxActions: Math.min(20, Math.max(6, Math.floor(budgets.maxActions / 3))),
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
        initialObs = await driver.observe()
      } catch (err) {
        log("info", `Hub restore after multi-screen note: ${String(err)}`)
      }

      // Evidence-driven business probes (arithmetic/sort/validation/persistence/async)
      if (
        !parsed.prefersCollectionOnly &&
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

  // 2. Collection path when objective requires it
  if (parsed.kinds.includes("inspect_collection") && parsed.collectionTargetCount) {
    log("phase", `Phase 2a: Collection objective — target ${parsed.collectionTargetCount} detail-verified records`)
    const listingUrl = initialObs.app.location || "/"
    const built = buildCollectionConfigFromObservation(initialObs, {
      targetCount: parsed.collectionTargetCount,
      objective: parsed.raw || "inspect collection",
    })

    if (!built.ok) {
      log("info", `Collection config failed: ${built.reason}`)
      subgoals = updateSubgoal(subgoals, "discover-listing", {
        status: built.needsHumanClarification ? "BLOCKED" : "FAILED",
        blockerReason: built.reason,
        evidence: built.evidence.warnings,
      })
      collectionProgress = {
        targetCount: parsed.collectionTargetCount,
        detailVerified: 0,
        listingOnly: 0,
        uniqueIds: 0,
        status: "CONFIG_FAILED",
        failures: [built.reason],
        resumeAvailable: false,
      }
      stoppingReason = built.needsHumanClarification ? "blocked" : "partial_objectives"
    } else {
      subgoals = updateSubgoal(subgoals, "discover-listing", {
        status: "COMPLETED",
        evidence: built.evidence.itemEvidence,
        progress: built.rationale,
      })
      subgoals = updateSubgoal(subgoals, "identify-records", {
        status: "COMPLETED",
        evidence: built.evidence.identityEvidence,
      })
      subgoals = updateSubgoal(subgoals, "resolve-pagination", {
        status: "COMPLETED",
        progress: built.paginationStrategy,
        evidence: built.evidence.paginationEvidence,
      })

      const checkpointPath = join(artifactDir, "collection-checkpoint.json")
      const csvPath = join(artifactDir, "verified-records.csv")
      const remainingActions = Math.max(5, budgets.maxActions - actionsUsed)
      const maxLoadMore = Math.min(40, remainingActions)

      try {
        const result = await runCollectionWorkflow({
          driver,
          objective: parsed.raw || `Inspect ${parsed.collectionTargetCount} records`,
          listingUrl,
          itemQuery: built.itemQuery,
          loadMoreQuery: built.loadMoreQuery,
          nextPageQuery: built.nextPageQuery,
          paginationStrategy: built.paginationStrategy === "none" ? "auto" : built.paginationStrategy,
          targetCount: parsed.collectionTargetCount,
          checkpointPath,
          maxLoadMoreIterations: maxLoadMore,
          identity: built.identity,
          extractDetail: built.extractDetail,
          onProgress: cp => {
            log("info", `Collection progress: ${cp.completedIds.length}/${parsed.collectionTargetCount} verified`)
          },
        })
        actionsUsed += result.detailVisits + result.loadMoreIterations + result.listingObservations
        const detailVerified = result.records.filter(r => r.verificationStatus === "detail_verified").length
        const listingOnly = result.records.filter(r => r.verificationStatus === "listing_only").length
        if (result.records.length) {
          writeVerifiedRecordsCsv(csvPath, result.records, [
            "recordId",
            "title",
            "sourceUrl",
            "listingUrl",
            "verificationStatus",
            "evidence",
            ...Object.keys(result.records[0]?.fields ?? {}),
          ])
        }
        resumeAvailable = detailVerified < parsed.collectionTargetCount && result.status !== "BLOCKED"
        collectionProgress = {
          targetCount: parsed.collectionTargetCount,
          detailVerified,
          listingOnly,
          uniqueIds: new Set(result.records.map(r => r.recordId).filter(Boolean)).size,
          status: result.status,
          paginationStrategy: built.paginationStrategy,
          csvPath: result.records.length ? csvPath : undefined,
          checkpointPath,
          failures: result.failures,
          resumeAvailable,
        }

        subgoals = updateSubgoal(subgoals, "inspect-details", {
          status: detailVerified >= parsed.collectionTargetCount ? "COMPLETED" : result.status === "BLOCKED" ? "BLOCKED" : "PARTIAL",
          progress: `${detailVerified}/${parsed.collectionTargetCount}`,
          progressCurrent: detailVerified,
          progressTarget: parsed.collectionTargetCount,
          evidence: result.records.slice(0, 5).map(r => `${r.recordId}:${r.verificationStatus}`),
          blockerReason: result.status === "BLOCKED" ? result.failures.join("; ") : undefined,
        })
        subgoals = updateSubgoal(subgoals, "verify-fields", {
          status: detailVerified > 0 ? (detailVerified >= parsed.collectionTargetCount ? "COMPLETED" : "PARTIAL") : "FAILED",
          progress: `${detailVerified} detail_verified`,
        })
        subgoals = updateSubgoal(subgoals, "export-csv", {
          status: result.records.length ? "COMPLETED" : "SKIPPED",
          evidence: result.records.length ? [csvPath] : [],
        })
        subgoals = updateSubgoal(subgoals, "report-completion", {
          status: detailVerified >= parsed.collectionTargetCount ? "COMPLETED" : "PARTIAL",
          progress: `${detailVerified}/${parsed.collectionTargetCount}`,
        })

        if (result.status === "BLOCKED") stoppingReason = "blocked"
        else if (detailVerified < parsed.collectionTargetCount) stoppingReason = "partial_objectives"
      } catch (err) {
        const message = String(err instanceof Error ? err.message : err)
        log("info", `Collection workflow error: ${message}`)
        collectionProgress = {
          targetCount: parsed.collectionTargetCount,
          detailVerified: 0,
          listingOnly: 0,
          uniqueIds: 0,
          status: "CONFIG_FAILED",
          failures: [message],
          resumeAvailable: false,
        }
        stoppingReason = "partial_objectives"
        subgoals = updateSubgoal(subgoals, "inspect-details", { status: "FAILED", blockerReason: message })
      }
    }

    // Collection-only goals skip unrelated CRUD/auth suites.
    if (parsed.prefersCollectionOnly) {
      subgoals = updateSubgoal(subgoals, "execute-workflows", { status: "SKIPPED", progress: "skipped: collection-only objective" })
      subgoals = updateSubgoal(subgoals, "explore-screens", { status: "SKIPPED", progress: "skipped: collection-only objective" })
      subgoals = updateSubgoal(subgoals, "detect-defects", { status: "SKIPPED", progress: "skipped: collection-only objective" })
    }
  }

  // 3. Workflow / advanced generator path (unless collection-only)
  if (!parsed.prefersCollectionOnly) {
    log("phase", "Phase 2b: Generating business workflows + advanced generator suites")
    const dataGen = options.dataGenerator ?? new TestDataGenerator(42)
    const workflowSuite: GeneratedWorkflowSuite = generateBusinessWorkflows(discovery, {
      platform: driver.platform,
      dataGenerator: dataGen,
      appId,
      disposableEnv: options.disposableEnv ?? true,
      rootNode: initialObs.root,
    })

    const provenanced: ProvenancedTestCase[] = [
      ...workflowSuite.allCases.map(testCase => ({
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
    const groundedObs =
      multiScreenResult?.observations?.length ? multiScreenResult.observations : [initialObs]
    const grounded = generateObservationGroundedCases({
      observations: groundedObs,
      platform: driver.platform,
      maxCases: Math.min(12, Math.max(4, budgets.maxTestCases)),
    })
    provenanced.push(...grounded)
    log("info", `Observation-grounded cases: ${grounded.length}`)

    for (const item of provenanced) {
      generatedCases.push(item.testCase)
      generatedTestSources.push({ key: item.testCase.key, source: item.source, rationale: item.rationale })
    }
    log("info", `Generated ${generatedCases.length} candidate cases (workflow+advanced)`)

    // Phase 12: quality gates before execution — pick the richest observed screen
    // (tables/forms), not merely the last navigated page (often Settings).
    const latestObs = (() => {
      const pool = multiScreenResult?.observations?.length
        ? multiScreenResult.observations
        : [initialObs]
      return [...pool].sort((a, b) => {
        const score = (o: Observation) => {
          const nodes = o.root ? (o.nodeCount ?? 0) : 0
          const text = `${o.app.title ?? ""} ${o.app.location ?? ""}`.toLowerCase()
          const bonus = /(product|order|customer|list|table|catalog)/.test(text) ? 50 : 0
          return nodes + bonus
        }
        return score(b) - score(a)
      })[0]!
    })()
    const gated = admitGeneratedCases(generatedCases, {
      observation: latestObs,
      knowledge,
      allowDestructive: options.allowDestructive,
      disposableEnv: options.disposableEnv ?? true,
    })
    log("info", `Quality gate: admitted=${gated.admitted.length} skipped=${gated.skipped.length}`)

    // Phase 12: run business oracles across multi-screen observations (evidence-backed only)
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

    // Phase 18: budget-aware schedule — high-value grounded cases first, reserve wrap-up time.
    let admittedForSchedule = gated.admitted
    const resumePath = options.resumeFrom
      ? options.resumeFrom.endsWith(".json")
        ? options.resumeFrom
        : checkpointPathFor(options.resumeFrom)
      : undefined
    const priorCheckpoint = resumePath ? loadAutonomousCheckpoint(resumePath) : null
    if (priorCheckpoint) {
      const identity = {
        packageName: options.target && "packageName" in options.target ? options.target.packageName : undefined,
        baseUrl: options.target && "baseUrl" in options.target ? options.target.baseUrl : undefined,
        serial: options.target && "serial" in options.target ? options.target.serial : undefined,
        screenBridgeUrl: options.target && "screenBridgeUrl" in options.target ? options.target.screenBridgeUrl : undefined,
      }
      const match = targetMatchesCheckpoint(priorCheckpoint, identity)
      if (!match.ok) {
        log("info", `Resume checkpoint rejected: ${match.reason}`)
      } else {
        const resumed = pendingCasesFromCheckpoint(priorCheckpoint, gated.admitted)
        admittedForSchedule = resumed.pending
        log("info", `Resuming: ${resumed.alreadyCompleted.length} completed cases skipped, ${admittedForSchedule.length} pending`)
        resumeAvailable = true
        if (priorCheckpoint.subgoals?.length) subgoals = priorCheckpoint.subgoals
      }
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
      // Admitted work remains after the case cap — record explicitly (Phase 18 audit gap).
      stoppingReason = "budget_exhausted_cases"
    }

    const candidateCases = schedulePlan.queue.map(item => item.testCase)
    const caseCheckpointDb = join(artifactDir, "case-checkpoints.sqlite")
    let llmCallsUsed = 0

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
      const completedKeys = executedCases.map(c => c.key)
      const pendingKeys = candidateCases.map(c => c.key).filter(k => !completedKeys.includes(k))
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
        pendingCases: candidateCases.filter(c => !completedKeys.includes(c.key)),
        budget: {
          maxRuntimeMs: budgets.maxRuntimeMs,
          maxActions: budgets.maxActions,
          maxTestCases: budgets.maxTestCases,
          actionsUsed,
          elapsedMs: Date.now() - startTime,
        },
        defectFingerprints: [...new Set(allDiscoveredDefects.map(d => `${d.kind}|${d.title}`))],
        stoppingReason,
        ...extra,
      })
      resumeAvailable = true
    }

    log("phase", `Phase 3: Autonomous execution of ${candidateCases.length} scheduled test cases`)
    for (const testCase of candidateCases) {
      const elapsedMs = Date.now() - startTime
      const scheduledMeta = schedulePlan.queue.find(q => q.testCase.key === testCase.key)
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
      if (llmCallsUsed >= budgets.maxLlmCalls) {
        stoppingReason = "budget_exhausted_cases"
        log("budget", `LLM call budget of ${budgets.maxLlmCalls} reached before [${testCase.key}]`)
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
        human: options.human,
        tiers: options.tiers,
        skills: options.skills,
        maxAttempts: budgets.maxRecoveryAttempts,
        checkpointPath: caseCheckpointDb,
        onEvent: event => {
          if (event.type === "action") actionsUsed++
        },
      })
      runReports.push(report)
      llmCallsUsed += report.metrics?.llmCalls ?? 0
      if (generatorStats) {
        generatorStats.executed++
        if (report.status === "passed") generatorStats.passed++
        else if (report.status === "failed") generatorStats.failed++
        else generatorStats.incomplete++
      }
      log("test-end", `Finished [${testCase.key}]: ${report.status} (${report.summary})`)
      writeCheckpoint()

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

      // Phase 12: business oracles on final step observation when relevant
      const lastStep = report.steps[report.steps.length - 1]
      if (lastStep?.postObservation) {
        try {
          const oracleBatch = runBusinessOracles({
            observation: lastStep.postObservation,
            priorObservation: lastStep.preObservation,
            requiredFields: testCase.tags.includes("negative") || testCase.tags.includes("boundary")
              ? ["required"]
              : undefined,
            sort: testCase.tags.some(t => /sort|metamorphic/i.test(t))
              ? (() => {
                  const values = extractNumericColumn(lastStep.postObservation!)
                  return values.length >= 2 ? { values, order: "asc" as const } : undefined
                })()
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

      // Per-step defect analysis using observations captured by the graph.
      for (const step of report.steps) {
        if (!step.action) continue
        const preObs = step.preObservation
        const postObs = step.postObservation
        if (!preObs || !postObs) continue
        const transitionDefects = detectDefectsInTransition({
          action: step.action,
          preObs,
          postObs,
          intendedFieldInvalid: testCase.tags.includes("negative") || testCase.tags.includes("boundary"),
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
      if (failedStepIndex >= 0 || report.status === "failed") {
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
            minimizeSteps: true,
          })
          investigations.push(investigation)
        } catch (err) {
          log("info", `Defect investigation note: ${String(err)}`)
        }
      }
    }

    subgoals = updateSubgoal(subgoals, "execute-workflows", {
      status: executedCases.length > 0 ? "COMPLETED" : "PARTIAL",
      progress: `${executedCases.length} executed`,
      evidence: executedCases.slice(0, 10).map(c => c.key),
    })
    subgoals = updateSubgoal(subgoals, "detect-defects", {
      status: "COMPLETED",
      progress: `${allDiscoveredDefects.length} defects`,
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
  if (
    !parsed.prefersCollectionOnly &&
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
      multiScreenResult && multiScreenResult.screens.length > 0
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
    const isTested = executedCases.some(tc => tc.tags.some(t => t.toLowerCase().includes(feat.category.toLowerCase())))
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
    caseOutcomes: runReports.map(r => ({
      key: r.title,
      status: (r.status === "passed" ? "pass" : r.status === "failed" ? "fail" : "error") as "pass" | "fail" | "error",
    })),
    budgetExhausted: stoppingReason.startsWith("budget_exhausted"),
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
  if (completion.overallCompleted) stoppingReason = "all_objectives_completed"
  else if (stoppingReason === "all_objectives_completed") stoppingReason = "partial_objectives"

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
        completedCaseKeys: executedCases.map(c => c.key),
        pendingCaseKeys: [],
        caseProgress: executedCases.map(c => ({
          key: c.key,
          status: (runReports.find(r => r.caseKey === c.key)?.status === "passed" ? "passed" : "failed") as "passed" | "failed",
        })),
        pendingCases: [],
        budget: {
          maxRuntimeMs: budgets.maxRuntimeMs,
          maxActions: budgets.maxActions,
          maxTestCases: budgets.maxTestCases,
          actionsUsed,
          elapsedMs: durationMs,
        },
        defectFingerprints: deduped.unique.map(u => u.fingerprint),
        stoppingReason,
      })
      resumeAvailable = stoppingReason.startsWith("budget_exhausted") || completion.incompleteSubgoals.length > 0
    } catch (err) {
      log("info", `Final checkpoint note: ${String(err)}`)
    }
  }

  const summaryParts = [
    `goal=${parsed.raw || "(default explore/workflow/defects)"}`,
    collectionProgress
      ? `collection=${collectionProgress.detailVerified}/${collectionProgress.targetCount} detail_verified (${collectionProgress.status})`
      : null,
    multiScreenResult ? `multiScreen=${multiScreenResult.screens.length}` : null,
    generatorStats
      ? `generators=${generatorStats.executed}/${generatorStats.admitted} admitted of ${generatorStats.generated}`
      : null,
    sessionSchedule ? `schedule=${sessionSchedule.queued}q/${sessionSchedule.deferred}deferred` : null,
    `oracles=${businessOracleResults.length}`,
    `cases=${executedCases.length} (${passedTests} passed, ${failedTests} failed)`,
    `defects=${deduped.uniqueCount} unique / ${deduped.totalObservations} observations (${confirmedDefects.length} confirmed)`,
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
    businessOracleCount: businessOracleResults.length,
    checkpointPath: sessionCheckpointPath,
  }, null, 2) + "\n")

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
      estimatedCostUsd: 0,
    },
    summary,
  }
}

void scoreCaseForObjective

// Silence unused import in case Observation is only used via types in some builds.
void (null as unknown as Observation)
void (null as unknown as VerifiedRecord)
