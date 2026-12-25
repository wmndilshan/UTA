export { buildRunGraph, RunState, summarize, type RunContext, type RunEvent } from "./graph"
export { runCase, type RunOptions } from "./runner"
export { safeDefaultAnswer } from "./humanTimeout"
export { resolveSpec, stableQuery, toSpec, planWithModel, planVisually, judgeExpectation, type Resolution } from "./planner"
export {
  SkillStore,
  SkillGraphStore,
  SKILL_QUARANTINE_THRESHOLD,
  skillLooksSecret,
  huntLabelsFromInstruction,
  screenHasAnyLabel,
  type Skill,
  type SkillMatch,
  type SkillGraphNode,
} from "./skills"
export { exploreApp, type ExploreOptions, type ExploreReport, type ExploredScreen } from "./explore"
export {
  classifyFailure,
  investigateDefect,
  minimizeReproductionSteps,
  FailureCategory,
  DefectReport,
  type DefectInvestigationOptions,
  type MinimizeStepsOptions,
} from "./defectInvestigation"
export {
  attemptSelfHealing,
  preventFalseHealing,
  type SelfHealingResult,
  type SelfHealingAuditEntry,
} from "./selfHealing"
export {
  detectDefectsInTransition,
  type DiscoveredDefect,
} from "./defectDiscovery"
export {
  runAutonomousTestingSession,
  type AutonomousBudgets,
  type AutonomousSessionOptions,
  type AutonomousSessionReport,
  type AutonomousSessionEvent,
  type CollectionProgressReport,
} from "./autonomousSession"
export {
  buildSchedule,
  canStartNextCase,
  estimateCaseCost,
  scoreCaseForObjective,
  type SchedulePlan,
  type ScheduledCase,
  type ScheduledCaseStatus,
} from "./autonomy/testScheduler"
export {
  dedupeDiscoveredDefects,
  defectFingerprint,
  uniqueDefectsAsDiscovered,
  type UniqueDefect,
  type DefectConfidenceClass,
} from "./defects/defectDedupe"
export {
  loadAutonomousCheckpoint,
  saveAutonomousCheckpoint,
  checkpointPathFor,
  pendingCasesFromCheckpoint,
  targetMatchesCheckpoint,
  type AutonomousSessionCheckpoint,
} from "./autonomy/sessionCheckpoint"
export {
  discoverMultiScreenApplication,
  type MultiScreenDiscoveryResult,
  type MultiScreenDiscoveryOptions,
  type ScreenDiscoveryEntry,
  type EntityHypothesis,
  type RelationshipHypothesis,
} from "./autonomy/multiScreenDiscovery"
export {
  evaluateArithmeticInvariant,
  evaluateArithmeticFromObservation,
  evaluateRequiredFieldValidation,
  evaluateSortOrder,
  extractNumericColumn,
  classifyPersistenceEvidence,
  evaluateTemporalCorrectness,
  runBusinessOracles,
  type BusinessOracleResult,
  type OracleCertainty,
  type PersistenceEvidenceLevel,
} from "./defects/businessOracles"
export {
  correlateActionToNetwork,
  detectApiUiMismatches,
  verifyPersistenceAcrossLevels,
  detectOracleDisagreements,
  verifyCrossViewConsistency,
  type CorrelatedNetworkActivity,
  type MultiLevelPersistenceReport,
  type PersistenceLevel,
  type PersistenceVerificationResult,
  type CrossViewEntity,
} from "./networkCorrelation"
export {
  calculateFunctionalCoverage,
  type FunctionalCoverageReport,
  type FeatureCoverageEntry,
} from "./coverageIntelligence"
export {
  runCollectionWorkflow,
  writeVerifiedRecordsCsv,
  type CollectionWorkflowOptions,
  type CollectionWorkflowResult,
  type CollectionCheckpoint,
  type CollectionSubtask,
  type CollectionRecordStatus,
  type CollectionPaginationStrategy,
  type VerifiedRecord,
} from "./collectionWorkflow"
export {
  buildCollectionConfigFromObservation,
  type BuiltCollectionConfig,
  type CollectionConfigResult,
  type PaginationStrategyKind,
} from "./collectionConfig"
export {
  parseObjective,
  evaluateObjectiveCompletion,
  updateSubgoal,
  type GoalKind,
  type Subgoal,
  type ParsedObjective,
  type SubgoalStatus,
} from "./goals"
export {
  runQaToolWorkflow,
  type ToolOrchestrationReport,
} from "./autonomy/toolOrchestration"
export {
  runFailureInvestigation,
  rankChangeCandidates,
  markReproducedRegression,
  synthesizeRegressionArtifacts,
  synthesizeNumericApiRegression,
  type FailureInvestigationOptions,
  type FailureInvestigationReport,
  type InvestigationStatus,
  type ChangeCausality,
  type InvestigationHypothesis,
  type ChangeCandidate,
  type RegressionArtifact,
} from "./investigation"
export {
  analyzeCrossLayer,
  apiResultsToFindings,
  type CrossLayerFinding,
} from "./api/crossLayer"
export { synthesizePlaywrightFromFindings } from "./api/playwrightApiRegression"
export { runAutonomousApiSession } from "./autonomy/apiSession"
