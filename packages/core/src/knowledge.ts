import { z } from "zod"
import { Platform } from "./platform"
import { Risk } from "./policy"
import { Assertion } from "./assertion"

/**
 * Fact provenance tracks the source and authority of application knowledge.
 * Prevents model hypotheses from being conflated with ground truth requirements.
 */
export const FactProvenance = z.enum([
  "observed",          // Directly recorded during live execution / UI observation
  "source_derived",     // Extracted from AST / Tree-sitter static analysis
  "user_requirement",   // Explicit user story, acceptance criteria, or specification
  "model_hypothesis",   // Inferred by LLM, unverified
  "verified",          // Executed and confirmed by deterministic assertion oracle
])
export type FactProvenance = z.infer<typeof FactProvenance>

export const KnowledgeElement = z.object({
  id: z.string(),
  role: z.string(),
  name: z.string().optional(),
  testId: z.string().optional(),
  screen: z.string().optional(),
  interactive: z.boolean().default(true),
  provenance: FactProvenance,
  confidence: z.number().min(0).max(1).default(1.0),
})
export type KnowledgeElement = z.infer<typeof KnowledgeElement>

export const FormRule = z.object({
  fieldId: z.string(),
  name: z.string().optional(),
  type: z.string().default("text"),
  required: z.boolean().default(false),
  pattern: z.string().optional(),
  minLength: z.number().int().optional(),
  maxLength: z.number().int().optional(),
  provenance: FactProvenance,
})
export type FormRule = z.infer<typeof FormRule>

export const KnowledgeForm = z.object({
  id: z.string(),
  screen: z.string(),
  submitElementId: z.string().optional(),
  rules: z.array(FormRule),
  provenance: FactProvenance,
})
export type KnowledgeForm = z.infer<typeof KnowledgeForm>

export const TransitionEdge = z.object({
  fromScreen: z.string(),
  toScreen: z.string(),
  triggerAction: z.string().describe("Human description of triggering action"),
  triggerElementId: z.string().optional(),
  requiresAuth: z.boolean().default(false),
  declaredRisk: Risk.default("reversible"),
  provenance: FactProvenance,
})
export type TransitionEdge = z.infer<typeof TransitionEdge>

export const AuthBoundary = z.object({
  publicScreens: z.array(z.string()),
  authenticatedScreens: z.array(z.string()),
  roles: z.record(z.array(z.string())).default({}),
  loginRoute: z.string().optional(),
  provenance: FactProvenance,
})
export type AuthBoundary = z.infer<typeof AuthBoundary>

export const WorkflowCategory = z.enum([
  "authentication",
  "crud_lifecycle",
  "form_validation",
  "navigation",
  "search_filter",
  "error_recovery",
  "authorization",
])
export type WorkflowCategory = z.infer<typeof WorkflowCategory>

export const TestableWorkflow = z.object({
  id: z.string(),
  title: z.string(),
  priority: z.enum(["critical", "high", "medium", "low"]).default("medium"),
  risk: Risk.default("reversible"),
  category: WorkflowCategory,
  screens: z.array(z.string()),
  steps: z.array(z.object({
    description: z.string(),
    action: z.string(),
    expected: z.string().optional(),
    assertion: Assertion.optional(),
  })),
  invariants: z.array(Assertion).default([]),
  provenance: FactProvenance,
})
export type TestableWorkflow = z.infer<typeof TestableWorkflow>

export const BusinessEntity = z.object({
  name: z.string(),
  identifierFields: z.array(z.string()).default([]),
  observedFields: z.array(z.string()).default([]),
  primaryScreen: z.string().optional(),
  provenance: FactProvenance.default("observed"),
})
export type BusinessEntity = z.infer<typeof BusinessEntity>

export const EntityRelationship = z.object({
  fromEntity: z.string(),
  toEntity: z.string(),
  cardinality: z.enum(["one_to_one", "one_to_many", "many_to_many"]).default("one_to_many"),
  foreignKeyField: z.string().optional(),
  description: z.string().optional(),
  provenance: FactProvenance.default("observed"),
})
export type EntityRelationship = z.infer<typeof EntityRelationship>

export const WorkflowPrecondition = z.object({
  workflowId: z.string(),
  prerequisiteEntities: z.array(z.string()).default([]),
  requiresAuth: z.boolean().default(false),
  prerequisiteScreen: z.string().optional(),
  inputDependencies: z.record(z.string()).default({}),
  provenance: FactProvenance.default("observed"),
})
export type WorkflowPrecondition = z.infer<typeof WorkflowPrecondition>

export const WorkflowStateModel = z.object({
  workflowId: z.string(),
  initialScreen: z.string(),
  intermediateScreens: z.array(z.string()).default([]),
  finalScreen: z.string(),
  lifecycleType: z.enum(["crud", "wizard", "transaction", "navigation"]).default("crud"),
  expectedPersistedFields: z.array(z.string()).default([]),
  provenance: FactProvenance.default("observed"),
})
export type WorkflowStateModel = z.infer<typeof WorkflowStateModel>

export const UserRoleDefinition = z.object({
  role: z.string(),
  accessibleScreens: z.array(z.string()).default([]),
  allowedActions: z.array(z.string()).default([]),
  deniedActions: z.array(z.string()).default([]),
  provenance: FactProvenance.default("observed"),
})
export type UserRoleDefinition = z.infer<typeof UserRoleDefinition>

export const ApplicationKnowledgeModel = z.object({
  appId: z.string(),
  platform: Platform,
  screens: z.array(z.object({
    name: z.string(),
    route: z.string().optional(),
    title: z.string().optional(),
    provenance: FactProvenance,
  })),
  elements: z.array(KnowledgeElement),
  forms: z.array(KnowledgeForm),
  transitions: z.array(TransitionEdge),
  auth: AuthBoundary.optional(),
  workflows: z.array(TestableWorkflow),
  entities: z.array(BusinessEntity).default([]),
  relationships: z.array(EntityRelationship).default([]),
  preconditions: z.array(WorkflowPrecondition).default([]),
  stateModels: z.array(WorkflowStateModel).default([]),
  roles: z.array(UserRoleDefinition).default([]),
  invariants: z.array(Assertion).default([]),
  version: z.string().default("1.0.0"),
})
export type ApplicationKnowledgeModel = z.infer<typeof ApplicationKnowledgeModel>

