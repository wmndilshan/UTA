/**
 * Public SDK entry point. Versioned, typed, usable without the CLI.
 */

export { createApiTestingAgent } from './agent/apiTestingAgent.js';
export type { ApiTestingAgent, AgentRunInput, AgentRunOptions, DiscoveryOutcome, ReplayOutcome } from './agent/apiTestingAgent.js';
export { createRegressionExecutor } from './agent/regressionExecutor.js';
export type { RegressionExecutor, RegressionCaseLike, RegressionRunOutcome } from './agent/regressionExecutor.js';
export { validateAgentConfig, validateBudgetConfig } from './agent/configValidator.js';

export { AGENT_VERSION, REPORT_SCHEMA_VERSION } from './reporting/reportBuilder.js';
export { buildRunReport, writeArtifacts } from './reporting/reportBuilder.js';

export { runDiscovery, parseSpecification, parseSpecificationInline, validateSpecification, loadRouteCatalog, parseRouteCatalogValue, routeCatalogToSpecDocument } from './discovery/index.js';
export type { DiscoveryInput, DiscoveryResult, SpecificationValidation } from './discovery/index.js';
export type { RouteCatalog, RouteCatalogOperation } from './discovery/routeCatalog.js';

export { buildApiKnowledge } from './understanding/apiKnowledge.js';
export { inferResources, inferDependencies, collectionPathOf, singularize } from './understanding/resourceGraph.js';

export { parseObjective, classifySubgoalText, mergeLlmSubgoals } from './planning/objectiveParser.js';
export type { Subgoal, SubgoalKind, ParsedObjective, ObjectiveLlmProvider } from './planning/objectiveParser.js';
export { buildTestPlan } from './planning/testPlanner.js';
export type { TestPlan, PlanItem, PlanItemKind } from './planning/testPlanner.js';

export { createRng, deriveSeed, hashString } from './generation/rng.js';
export type { Rng } from './generation/rng.js';
export { generateValidValue, generateValidRequest } from './generation/validData.js';
export type { GeneratedRequest } from './generation/validData.js';
export { generateNegativeCases } from './generation/invalidData.js';
export type { NegativeCase } from './generation/invalidData.js';
export { generateBoundaryCases } from './generation/boundaryData.js';
export type { BoundaryCase } from './generation/boundaryData.js';
export { generatePropertyVariations } from './generation/propertyGenerator.js';
export { generateCrudWorkflow, generateBusinessWorkflows, mutateBodyForUpdate } from './generation/workflowGenerator.js';
export type { WorkflowPlan, WorkflowStepPlan, StepVerification } from './generation/workflowGenerator.js';

export { createCredentialProvider, EnvCredentialSource, StaticCredentialSource } from './authentication/credentialProvider.js';
export { AuthManager, buildProfileMap } from './authentication/tokenLifecycle.js';

export { buildNetworkGuard, classifyIp } from './execution/networkGuard.js';
export { HttpClient, classifyTransportError } from './execution/httpClient.js';
export type { HttpResult, HttpOutcome, HttpFailure, HttpFailureKind, HttpExecOptions } from './execution/httpClient.js';
export { RateLimiter } from './execution/rateLimiter.js';
export { shouldRetry, parseRetryAfter, jitter, DEFAULT_RETRY_POLICY, IDEMPOTENT_METHODS } from './execution/retryPolicy.js';
export type { RetryPolicyConfig, RetryDecision } from './execution/retryPolicy.js';
export { buildRequest, substitutePathParams, joinUrl } from './execution/requestBuilder.js';
export { ConcurrencyPool, sendWithRetry } from './execution/scheduler.js';

export { WorkflowEngine } from './workflows/stateMachine.js';
export type { WorkflowRunOutcome, WorkflowRunContext, CreatedResource } from './workflows/stateMachine.js';
export { ResourceLifecycle } from './workflows/resourceLifecycle.js';
export { walkPagination } from './workflows/pagination.js';
export type { PaginationWalkOutcome } from './workflows/pagination.js';

export { validateJsonSchema } from './oracles/schemaValidator.js';
export { compileExpression, evaluateInvariant } from './oracles/businessOracle.js';
export { checkStatusAssertion } from './oracles/statusOracle.js';
export { isStatusDocumented, checkContentType, recognizeProblemDetails, responseSchemaForStatus, mediaTypesForStatus } from './oracles/contractOracle.js';
export { evaluateAssertions, positiveAssertions, negativeAssertions } from './oracles/evaluate.js';

export { classifyFailure } from './investigation/classifier.js';
export type { ClassificationInput, ClassifiedFinding } from './investigation/classifier.js';
export { findingFingerprint } from './investigation/fingerprints.js';
export { reproduceFinding, reproduceFindingAllowed } from './investigation/reproducer.js';
export { minimizeTestCase } from './investigation/minimizer.js';
export { buildRegressionCase, writeRegressionArtifacts, toTypeScriptExport, toCurlScript, regressionName } from './investigation/regressionGenerator.js';
export type { RegressionCase } from './investigation/regressionGenerator.js';

export { ExecutionHistory, knowledgeSnapshot, persistKnowledge, loadKnowledgeSnapshot } from './memory/executionHistory.js';

export { BudgetManager } from './agent/budgetManager.js';
export type { BudgetKind } from './agent/budgetManager.js';
export { createEventEmitter } from './domain/events.js';
export type { AgentEvent, AgentEventName, EventListener, EventEmitter } from './domain/events.js';
export { createRedactor, REDACTED } from './domain/redaction.js';
export type { Redactor } from './domain/redaction.js';

export { ApiAgentError, ConfigError, DiscoveryError, SpecInvalidError, NetworkPolicyViolation, BudgetExhaustedError, toStructuredError } from './domain/errors.js';
export type { ErrorCode } from './domain/errors.js';

export type {
  AgentConfig,
  TargetConfig,
  NetworkPolicy,
  AuthProfileConfig,
  TestRoleConfig
} from './domain/config.js';

export type {
  ApiOperation,
  ApiSpecDocument,
  ApiKnowledge,
  JsonSchema,
  TestCase,
  TestCaseResult,
  TestCaseKind,
  PlannedRequest,
  AssertionSpec,
  AssertionResult,
  Finding,
  Observation,
  DefectCategory,
  FindingClassification,
  RunResult,
  RunReport,
  RunStatus,
  RunMode,
  EnvironmentClass,
  Provenance,
  BudgetConfig,
  BudgetUsage,
  OperationCoverage,
  CapturedResponse,
  FailureClass,
  ViolationDescriptor,
  InvariantSpec,
  PaginationSpec,
  SecurityScheme,
  ServerSpec,
  SpecInfo,
  SpecWarning
} from './domain/models.js';
