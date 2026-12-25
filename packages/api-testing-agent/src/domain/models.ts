/**
 * Core domain model for the API Testing Agent.
 *
 * Pure data structures with no dependencies on HTTP transport, AI providers,
 * CLI or reporting. All other modules import from here.
 */

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

/**
 * Evidence provenance. Every piece of knowledge the agent holds is tagged so
 * that inferred rules are never mistaken for observed facts.
 */
export type Provenance = 'OBSERVED' | 'SPECIFIED' | 'INFERRED' | 'USER_CONFIRMED' | 'UNKNOWN';

export type EnvironmentClass = 'local' | 'test' | 'staging' | 'production';

export type RunMode = 'read-only' | 'mutation';

// ---------------------------------------------------------------------------
// JSON Schema (supported subset, normalized to Draft 2020-12 semantics)
// ---------------------------------------------------------------------------

export interface JsonSchema {
  $ref?: string;
  type?: string | string[];
  format?: string;
  enum?: Array<string | number | boolean | null>;
  const?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  /** Normalized 2020-12 form: single schema, `false` (no extra items) or `true`. */
  items?: JsonSchema | boolean;
  prefixItems?: JsonSchema[];
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  /** Normalized numeric form (OpenAPI 3.0 boolean form is converted at parse time). */
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  allOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  not?: JsonSchema;
  /** OpenAPI 3.0 legacy; converted into `type: [..., 'null']` at parse time. */
  nullable?: boolean;
  title?: string;
  description?: string;
  default?: unknown;
  example?: unknown;
  examples?: unknown[];
  deprecated?: boolean;
  readOnly?: boolean;
  writeOnly?: boolean;
  /** Arbitrary vendor extensions preserved for downstream modules. */
  [key: string]: unknown;
}

export interface SchemaValidationIssue {
  instancePath: string;
  schemaPath: string;
  keyword: string;
  message: string;
  expected?: string;
  actual?: string;
}

export interface SchemaValidationResult {
  valid: boolean;
  issues: SchemaValidationIssue[];
  /** Formats that were validated (vs. skipped as unknown formats). */
  checkedFormats: string[];
}

// ---------------------------------------------------------------------------
// OpenAPI surface (normalized internal representation)
// ---------------------------------------------------------------------------

export type ParameterLocation = 'path' | 'query' | 'header' | 'cookie';

export interface ParameterSpec {
  name: string;
  in: ParameterLocation;
  required: boolean;
  schema?: JsonSchema;
  description?: string;
  deprecated?: boolean;
  style?: string;
  explode?: boolean;
  example?: unknown;
  /** Rare OpenAPI parameter form: media-type-keyed schemas. */
  content?: Record<string, { schema?: JsonSchema }>;
}

export interface MediaTypeObject {
  schema?: JsonSchema;
  example?: unknown;
  examples?: Record<string, { value?: unknown; summary?: string }>;
}

export interface ResponseSpec {
  /** '200', '404', '4XX' or 'default'. */
  statusCode: string;
  description?: string;
  content?: Record<string, MediaTypeObject>;
  headers?: Record<string, { schema?: JsonSchema; required?: boolean; description?: string }>;
}

export interface RequestBodySpec {
  required: boolean;
  content: Record<string, MediaTypeObject>;
  description?: string;
}

export type SecuritySchemeKind =
  | 'http'
  | 'apiKey'
  | 'oauth2'
  | 'openIdConnect'
  | 'openIdConnectDiscovery' // OpenAPI 3.2 discovery variant
  | 'mutualTLS';

export interface SecurityScheme {
  name: string;
  kind: SecuritySchemeKind;
  /** For kind 'http': 'basic' | 'bearer' | digest... */
  scheme?: string;
  bearerFormat?: string;
  /** For kind 'apiKey'. */
  in?: ParameterLocation;
  paramName?: string;
  flows?: Record<string, { tokenUrl?: string; refreshUrl?: string; authorizationUrl?: string; scopes?: Record<string, string> }>;
  description?: string;
}

export interface SecurityRequirement {
  scheme: string;
  scopes: string[];
}

export interface ServerSpec {
  url: string;
  description?: string;
  variables?: Record<string, { default: string; enum?: string[]; description?: string }>;
}

// --- Contract extensions (x-* fields) the agent understands ---------------

export interface InvariantSpec {
  name?: string;
  /** 'response' evaluates against the operation response; 'state-delta' gets
   *  {request, before, after} context from a documented read operation. */
  scope: 'response' | 'state-delta';
  expression: string;
  description?: string;
  readOperationId?: string;
  severity?: 'error' | 'warning';
}

export interface PaginationSpec {
  style: 'offset' | 'cursor' | 'page';
  limitParam?: string;
  offsetParam?: string;
  pageParam?: string;
  pageSizeParam?: string;
  cursorParam?: string;
  nextCursorField?: string;
  itemsField?: string;
  maxPages?: number;
}

export interface IdempotencySpec {
  header: string;
  behavior: 'same-key-returns-original' | 'same-key-rejected';
}

export interface OpenApiLink {
  operationId?: string;
  operationRef?: string;
  parameters?: Record<string, string>;
  description?: string;
}

// --- Operation -------------------------------------------------------------

export interface ApiOperation {
  /** Stable id: operationId when present, otherwise `${method} ${path}`. */
  id: string;
  operationId?: string;
  method: HttpMethod;
  /** Templated path, e.g. /users/{id}. */
  path: string;
  tags: string[];
  summary?: string;
  description?: string;
  deprecated: boolean;
  parameters: ParameterSpec[];
  requestBody?: RequestBodySpec;
  responses: Record<string, ResponseSpec>;
  /** Effective security (operation-level override or document-level default). */
  security: SecurityRequirement[];
  servers?: ServerSpec[];
  links?: Record<string, OpenApiLink>;
  invariants: InvariantSpec[];
  pagination?: PaginationSpec;
  idempotency?: IdempotencySpec;
  provenance: Provenance;
}

export type SpecFormat = 'openapi' | 'swagger';

export interface SpecInfo {
  format: SpecFormat;
  /** Declared version, e.g. '2.0', '3.0.3', '3.1.0', '3.2.1'. */
  version: string;
  title: string;
  description?: string;
}

export interface SpecWarning {
  code: string;
  message: string;
  pointer?: string;
  severity: 'warning' | 'unsupported';
}

export interface ApiSpecDocument {
  specInfo: SpecInfo;
  servers: ServerSpec[];
  operations: ApiOperation[];
  securitySchemes: Record<string, SecurityScheme>;
  warnings: SpecWarning[];
  source: { kind: 'file' | 'url' | 'inline' | 'route-catalog'; location: string };
}

// ---------------------------------------------------------------------------
// API knowledge model (understanding layer)
// ---------------------------------------------------------------------------

export interface ResourceModel {
  name: string;
  pathTemplate: string;
  singular: string;
  identifierParam: string;
  operations: {
    create?: string;
    list?: string;
    read?: string;
    update?: string;
    delete?: string;
    custom: string[];
  };
  provenance: Provenance;
}

export interface OperationDependency {
  fromOperationId: string;
  toOperationId: string;
  /** Name of the parameter on `toOperationId` fed by `fromOperationId`. */
  param: string;
  source: 'response-body';
  /** Candidate response fields to extract, ordered by preference. */
  extractFrom: string[];
  provenance: Provenance;
}

export interface ApiKnowledge {
  spec: ApiSpecDocument;
  resources: ResourceModel[];
  dependencies: OperationDependency[];
  invariants: { operationId: string; invariant: InvariantSpec }[];
  paginationOps: { operationId: string; spec: PaginationSpec; provenance: Provenance }[];
  authRequirements: Record<string, { requirements: SecurityRequirement[]; provenance: Provenance }>;
  observations: ApiObservation[];
}

export interface ApiObservation {
  runId: string;
  operationId: string;
  kind: string;
  value: unknown;
  at: string;
}

// ---------------------------------------------------------------------------
// Test cases
// ---------------------------------------------------------------------------

export type TestCaseKind =
  | 'positive'
  | 'negative'
  | 'boundary'
  | 'property'
  | 'workflow'
  | 'auth'
  | 'consistency';

export interface PlannedRequest {
  method: HttpMethod;
  path: string;
  pathParams?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
  contentType?: string;
}

export type ViolationKind =
  | 'missing-required'
  | 'type'
  | 'enum'
  | 'format'
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  | 'minimum'
  | 'maximum'
  | 'exclusive-minimum'
  | 'exclusive-maximum'
  | 'multipleOf'
  | 'minItems'
  | 'maxItems'
  | 'additional-properties'
  | 'null'
  | 'content-type'
  | 'malformed'
  | 'missing-parameter';

export interface ViolationDescriptor {
  kind: ViolationKind;
  /** Location of the violated constraint, e.g. 'body.email' or 'query.limit'. */
  field: string;
  /** True when the violated constraint is declared in the authoritative contract. */
  documented: boolean;
  expected: string;
  actual?: string;
}

export type AssertionType =
  | 'status-in'
  | 'not-status'
  | 'schema-valid'
  | 'content-type'
  | 'invariant'
  | 'persistence-equals'
  | 'field-equals'
  | 'sorted-monotonic'
  | 'pagination-no-duplicates'
  | 'pagination-completeness'
  | 'idempotent-same-id'
  | 'resource-gone'
  | 'json-path-exists';

export interface AssertionSpec {
  type: AssertionType;
  statuses?: number[];
  schemaPointer?: string;
  invariant?: string;
  fields?: Record<string, unknown>;
  jsonPath?: string;
  description: string;
  /** 'defect' assertions create findings when they fail; others are advisory. */
  severity: 'defect' | 'warning' | 'info';
}

export interface TestCase {
  id: string;
  kind: TestCaseKind;
  name: string;
  operationId: string;
  seed: number;
  request: PlannedRequest;
  assertions: AssertionSpec[];
  violation?: ViolationDescriptor;
  workflow?: { workflowId: string; stepIndex: number; dependsOn?: string[] };
  priority: number;
  meta?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Execution results
// ---------------------------------------------------------------------------

export type FailureClass =
  | 'http-error'
  | 'network-failure'
  | 'timeout'
  | 'dns-failure'
  | 'tls-failure'
  | 'authentication-failure'
  | 'agent-error'
  | 'application-defect'
  | 'response-too-large'
  | 'blocked-redirect'
  | 'network-policy'
  | 'aborted'
  | 'budget-exhausted';

export interface CapturedResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyText?: string;
  body?: unknown;
  contentType?: string;
  bytes: number;
  elapsedMs: number;
  request: {
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: unknown;
    bodyText?: string;
  };
  redirects: string[];
  /** True when headers/body were redacted before storage. */
  redacted: boolean;
}

export type AssertionOutcome = 'passed' | 'failed' | 'errored' | 'skipped';

export interface AssertionResult {
  assertion: AssertionSpec;
  outcome: AssertionOutcome;
  message?: string;
  expected?: string;
  actual?: string;
  /** Semantic subject for defect fingerprinting (field pointer, invariant, trigger). */
  subject?: string;
}

export type TestCaseStatus = 'passed' | 'failed' | 'errored' | 'blocked' | 'skipped';

export interface TestCaseResult {
  testCaseId: string;
  operationId: string;
  status: TestCaseStatus;
  response?: CapturedResponse;
  assertions: AssertionResult[];
  error?: { code: string; message: string; classification: FailureClass };
  startedAt: string;
  finishedAt: string;
  attempts: number;
}

// ---------------------------------------------------------------------------
// Defect intelligence
// ---------------------------------------------------------------------------

export type DefectCategory =
  | 'contract_violation'
  | 'incorrect_status'
  | 'incorrect_calculation'
  | 'validation_gap'
  | 'persistence_failure'
  | 'data_integrity'
  | 'incorrect_filter'
  | 'incorrect_sort'
  | 'pagination_inaccuracy'
  | 'authorization_contract_violation'
  | 'unexpected_server_error'
  | 'state_transition_failure';

export type FindingClassification =
  | 'CONFIRMED'
  | 'SUSPECTED'
  | 'INCONCLUSIVE'
  | 'AGENT_FAILURE'
  | 'ENVIRONMENT_FAILURE';

export interface Observation {
  runId: string;
  testCaseId: string;
  operationId: string;
  at: string;
  request: { method: string; path: string; query?: Record<string, unknown>; bodySummary?: unknown };
  response?: { status: number; contentType?: string; bodySummary?: unknown };
  assertion: { type: string; message: string; expected?: string; actual?: string };
  violation?: ViolationDescriptor;
  transportError?: { classification: FailureClass; code: string };
}

export interface Finding {
  id: string;
  fingerprint: string;
  category: DefectCategory;
  classification: FindingClassification;
  operation: { operationId: string; method: HttpMethod; path: string };
  /** Semantic location of the defect (field pointer, invariant name, trigger). */
  subject: string;
  summary: string;
  expected: string;
  actual: string;
  severity: 'critical' | 'major' | 'minor' | 'info';
  confidence: number;
  observations: Observation[];
  firstSeenAt: string;
  lastSeenAt: string;
  reproduction: {
    status: 'reproduced' | 'not-reproduced' | 'not-attempted' | 'mutation-blocked';
    attempts: number;
    note?: string;
  };
  minimizedRequest?: PlannedRequest;
  regression?: { name: string; jsonPath: string; tsPath?: string; curlPath?: string };
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export interface BudgetConfig {
  maxRequests?: number;
  maxOperations?: number;
  maxTestCases?: number;
  maxDurationMs?: number;
  maxResponseBytes?: number;
  maxConcurrency?: number;
  maxRetries?: number;
  maxLlmCalls?: number;
  maxCostUsd?: number;
}

export interface BudgetUsage {
  requests: number;
  operations: number;
  testCases: number;
  elapsedMs: number;
  responseBytes: number;
  maxConcurrency: number;
  retries: number;
  llmCalls: number;
  costUsd: number;
}

// ---------------------------------------------------------------------------
// Run results
// ---------------------------------------------------------------------------

export type RunStatus = 'completed' | 'incomplete' | 'failed' | 'cancelled';

export interface RunCounters {
  testsPlanned: number;
  testsGenerated: number;
  testsExecuted: number;
  testsPassed: number;
  testsFailed: number;
  testsErrored: number;
  testsBlocked: number;
  testsSkipped: number;
  assertions: number;
  assertionsPassed: number;
  assertionsFailed: number;
  requests: number;
  responseBytes: number;
  retries: number;
  workflowsExecuted: number;
}

export interface OperationCoverage {
  operationId: string;
  method: HttpMethod;
  path: string;
  discovered: boolean;
  tested: boolean;
  testCases: number;
  statusesSeen: number[];
  findings: number;
}

export interface RunResult {
  runId: string;
  status: RunStatus;
  reason?: string;
  objective: string;
  mode: RunMode;
  environment: EnvironmentClass;
  baseUrl: string;
  seed: number;
  startedAt: string;
  finishedAt: string;
  discovery: { operations: number; warnings: number };
  counters: RunCounters;
  findings: Finding[];
  coverage: OperationCoverage[];
  budget: { configured: BudgetConfig; usage: BudgetUsage };
  warnings: string[];
  artifacts: { dir: string; files: string[] };
}

export interface RunReport extends RunResult {
  schemaVersion: string;
  agentVersion: string;
  subgoals: string[];
  knowledgeSummary: { resources: number; dependencies: number; invariants: number };
}
