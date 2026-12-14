import {
  ApplicationKnowledgeModel,
  AuthBoundary,
  BusinessEntity,
  EntityRelationship,
  FactProvenance,
  KnowledgeElement,
  KnowledgeForm,
  Platform,
  TestableWorkflow,
  TestCase,
  TransitionEdge,
  UserRoleDefinition,
  WorkflowPrecondition,
  WorkflowStateModel,
  type Observation,
  type TestCaseInput,
  flatten,
  isInteractive,
  labelOf,
} from "@uta/core"
import type { AppModel } from "@uta/code-intel"

export interface BuildKnowledgeInput {
  appId?: string
  platform: Platform
  appModel?: AppModel
  observation?: Observation
  story?: string
  requirements?: string[]
}

/**
 * Builds an ApplicationKnowledgeModel combining static source intelligence (AppModel),
 * live observations, and user stories while rigorously tracking fact provenance.
 */
export function buildKnowledgeModel(input: BuildKnowledgeInput): ApplicationKnowledgeModel {
  const appId = input.appId ?? input.appModel?.android?.packageName ?? input.observation?.app.appId ?? "app"
  const platform = input.platform

  const screens: ApplicationKnowledgeModel["screens"] = []
  const elements: KnowledgeElement[] = []
  const forms: KnowledgeForm[] = []
  const transitions: TransitionEdge[] = []

  // 1. Ingest source-derived facts from AppModel
  if (input.appModel) {
    for (const s of input.appModel.screens) {
      screens.push({
        name: s.name,
        route: s.route,
        title: s.name,
        provenance: "source_derived",
      })
    }

    for (const e of input.appModel.elements) {
      elements.push({
        id: e.testId || e.label || `elem-${elements.length + 1}`,
        role: e.role,
        name: e.label,
        testId: e.testId,
        screen: e.screen,
        interactive: e.role === "button" || e.role === "input" || e.role === "link" || e.role === "toggle",
        provenance: "source_derived",
        confidence: 0.95,
      })
    }

    for (const f of input.appModel.forms) {
      forms.push({
        id: `form-${forms.length + 1}`,
        screen: f.screen ?? "Main",
        submitElementId: f.submit?.testId ?? f.submit?.label,
        rules: f.fields.map(field => ({
          fieldId: field.testId ?? field.name ?? "field",
          name: field.name ?? field.label,
          type: field.type ?? "text",
          required: field.required ?? false,
          provenance: "source_derived",
        })),
        provenance: "source_derived",
      })
    }

    for (const edge of input.appModel.navEdges) {
      transitions.push({
        fromScreen: edge.from ?? "Start",
        toScreen: edge.to,
        triggerAction: `Navigate from ${edge.from ?? "Start"} to ${edge.to}`,
        requiresAuth: false,
        declaredRisk: "reversible",
        provenance: "source_derived",
      })
    }
  }

  // 2. Ingest live observation facts
  if (input.observation) {
    const root = input.observation.root
    const obsScreenName = input.observation.app.title || input.observation.app.location || "HomeScreen"
    if (!screens.some(s => s.name === obsScreenName)) {
      screens.push({
        name: obsScreenName,
        route: input.observation.app.location,
        title: input.observation.app.title,
        provenance: "observed",
      })
    }

    const flatNodes = flatten(root)
    for (const node of flatNodes) {
      if (isInteractive(node) || node.role === "heading") {
        elements.push({
          id: node.id,
          role: node.role,
          name: labelOf(node),
          testId: node.testId,
          screen: obsScreenName,
          interactive: isInteractive(node),
          provenance: "observed",
          confidence: 1.0,
        })
      }
    }
  }

  // 3. Synthesize Authentication Boundary — only when login evidence exists.
  // Never invent loginRoute="/login" for apps that merely have public screens
  // (Phase 16 fixture failure: auth cases admitted with zero login UI).
  const publicScreens: string[] = []
  const authScreens: string[] = []
  let loginRoute: string | undefined
  let loginScreenName: string | undefined

  for (const s of screens) {
    const str = `${s.name} ${s.route ?? ""} ${s.title ?? ""}`.toLowerCase()
    if (/(login|signin|sign-in|auth|register|signup|sign-up)/.test(str)) {
      publicScreens.push(s.name)
      if (!loginRoute) {
        loginRoute = s.route ?? s.name
        loginScreenName = s.name
      }
    } else if (/(dashboard|account|profile|settings|checkout|admin)/.test(str)) {
      authScreens.push(s.name)
    } else {
      publicScreens.push(s.name)
    }
  }

  const hasPasswordFormEvidence = forms.some(f =>
    f.rules.some(r => /password|passcode|pin/i.test(`${r.name ?? ""} ${r.fieldId ?? ""}`)),
  )
  const hasIdentityFormEvidence = forms.some(f =>
    f.rules.some(r => /email|username|user.?name|user.?id|login/i.test(`${r.name ?? ""} ${r.fieldId ?? ""}`)),
  )
  const hasLoginElementEvidence = elements.some(e =>
    /password|passcode|sign[ -]?in|log[ -]?in/i.test(`${e.name ?? ""} ${e.testId ?? ""} ${e.role ?? ""}`),
  )
  const hasLoginEvidence =
    Boolean(loginRoute) ||
    (hasPasswordFormEvidence && hasIdentityFormEvidence) ||
    hasLoginElementEvidence

  const auth: AuthBoundary | undefined = hasLoginEvidence
    ? {
        publicScreens,
        authenticatedScreens: authScreens,
        roles: {},
        loginRoute: loginRoute ?? loginScreenName ?? "Login",
        provenance: loginRoute || hasPasswordFormEvidence ? "source_derived" : "model_hypothesis",
      }
    : undefined

  // 4. Synthesize Prioritized Testable Workflows
  const workflows: TestableWorkflow[] = []

  // Workflow A: Authentication Lifecycle (evidence-gated)
  if (auth && hasLoginEvidence) {
    workflows.push({
      id: "auth-positive",
      title: "User logs in with valid credentials successfully",
      priority: "critical",
      risk: "reversible",
      category: "authentication",
      screens: [auth.loginRoute ?? "LoginPage"],
      steps: [
        { description: "Enter valid username/email", action: 'typeText "tester@example.com" into email input', expected: 'value is "tester@example.com"' },
        { description: "Enter valid password", action: 'typeText "SecurePassword123!" into password input', expected: "password is typed" },
        { description: "Submit authentication form", action: 'tap "Sign in" or "Log in"', expected: "User is navigated to authenticated screen" },
      ],
      invariants: [{ kind: "noCrash" }, { kind: "no500Errors" }],
      provenance: input.story ? "user_requirement" : "source_derived",
    })

    workflows.push({
      id: "auth-negative-bad-password",
      title: "User cannot log in with invalid credentials",
      priority: "high",
      risk: "reversible",
      category: "authentication",
      screens: [auth.loginRoute ?? "LoginPage"],
      steps: [
        { description: "Enter valid email", action: 'typeText "tester@example.com" into email input' },
        { description: "Enter incorrect password", action: 'typeText "WrongPassword" into password input' },
        { description: "Submit authentication form", action: 'tap "Sign in"', expected: "Error alert or invalid credentials message is shown" },
      ],
      invariants: [{ kind: "noCrash" }, { kind: "no500Errors" }],
      provenance: "source_derived",
    })

    workflows.push({
      id: "auth-negative-empty-fields",
      title: "Required login fields enforce validation when submitted empty",
      priority: "medium",
      risk: "readOnly",
      category: "form_validation",
      screens: [auth.loginRoute ?? "LoginPage"],
      steps: [
        { description: "Leave credentials empty and click submit", action: 'tap "Sign in"', expected: "Validation errors displayed on required fields" },
      ],
      invariants: [{ kind: "noCrash" }],
      provenance: "user_requirement",
    })
  }

  // Workflow B: Form Validation & Boundaries
  for (const f of forms) {
    const requiredRules = f.rules.filter(r => r.required)
    if (requiredRules.length > 0) {
      workflows.push({
        id: `form-req-${f.id}`,
        title: `Verify required fields enforcement on form ${f.id}`,
        priority: "high",
        risk: "reversible",
        category: "form_validation",
        screens: [f.screen],
        steps: [
          { description: "Submit form without populating required fields", action: `tap submit on form ${f.id}`, expected: "Required field validation messages visible" },
        ],
        invariants: [{ kind: "noCrash" }],
        provenance: "source_derived",
      })
    }
  }

  // Workflow C: Navigation Graph Transitions
  for (const trans of transitions.slice(0, 5)) {
    workflows.push({
      id: `nav-${trans.fromScreen}-to-${trans.toScreen}`,
      title: `Navigate from ${trans.fromScreen} to ${trans.toScreen} and verify view`,
      priority: "medium",
      risk: "reversible",
      category: "navigation",
      screens: [trans.fromScreen, trans.toScreen],
      steps: [
        { description: `Trigger action ${trans.triggerAction}`, action: trans.triggerAction, expected: `Screen is ${trans.toScreen}` },
      ],
      invariants: [{ kind: "noCrash" }, { kind: "notBlank", minNodes: 3 }],
      provenance: trans.provenance,
    })
  }

  // 5. Discover Business Entities & Relationships (Milestone B)
  const entities = discoverBusinessEntities(input.observation, forms, input.appModel)
  const relationships = discoverEntityRelationships(entities, forms, input.observation)

  // 6. Synthesize Preconditions & State Models
  const preconditions: WorkflowPrecondition[] = []
  const stateModels: WorkflowStateModel[] = []

  // Workflow D: Business Lifecycle (CRUD & Multi-step Wizard)
  for (const ent of entities) {
    const wfId = `lifecycle-${ent.name.toLowerCase()}`
    workflows.push({
      id: wfId,
      title: `Complete ${ent.name} Business Lifecycle: Create, Verify, and Persist`,
      priority: "high",
      risk: "reversible",
      category: "crud_lifecycle",
      screens: [ent.primaryScreen ?? "Main"],
      steps: [
        { description: `Create new ${ent.name} with valid required fields`, action: `Submit ${ent.name} creation form`, expected: `${ent.name} created and visible in list` },
        { description: `Search or filter for created ${ent.name}`, action: `Filter by ${ent.name} identifier`, expected: `${ent.name} appears in filtered table` },
        { description: `Verify persistence of ${ent.name} across reload and revisited views`, action: "Reload or revisit screen", expected: `All declared fields for ${ent.name} remain persisted` },
      ],
      invariants: [{ kind: "noCrash" }, { kind: "no500Errors" }],
      provenance: ent.provenance,
    })

    preconditions.push({
      workflowId: wfId,
      prerequisiteEntities: relationships.filter(r => r.fromEntity === ent.name).map(r => r.toEntity),
      requiresAuth: false,
      prerequisiteScreen: ent.primaryScreen,
      inputDependencies: {},
      provenance: ent.provenance,
    })

    stateModels.push({
      workflowId: wfId,
      initialScreen: ent.primaryScreen ?? "Main",
      intermediateScreens: [],
      finalScreen: ent.primaryScreen ?? "Main",
      lifecycleType: "crud",
      expectedPersistedFields: ent.observedFields,
      provenance: ent.provenance,
    })
  }

  // 7. Synthesize User Role Definitions
  const roles: UserRoleDefinition[] = []
  if (auth && Object.keys(auth.roles).length > 0) {
    for (const [roleName, screensList] of Object.entries(auth.roles)) {
      roles.push({
        role: roleName,
        accessibleScreens: screensList,
        allowedActions: ["view", "navigate"],
        deniedActions: roleName.toLowerCase().includes("guest") ? ["mutate", "delete"] : [],
        provenance: "source_derived",
      })
    }
  } else {
    roles.push({
      role: "StandardUser",
      accessibleScreens: screens.map(s => s.name),
      allowedActions: ["view", "submit", "filter"],
      deniedActions: [],
      provenance: "observed",
    })
  }

  return {
    appId,
    platform,
    screens,
    elements,
    forms,
    transitions,
    auth,
    workflows,
    entities,
    relationships,
    preconditions,
    stateModels,
    roles,
    invariants: [{ kind: "noCrash" }, { kind: "no500Errors" }],
    version: "1.0.0",
  }
}

/**
 * Automatically discovers domain business entities from live observations, tables, forms, and headings.
 */
export function discoverBusinessEntities(
  observation?: Observation,
  forms: KnowledgeForm[] = [],
  appModel?: AppModel,
): BusinessEntity[] {
  const entities: BusinessEntity[] = []
  const seen = new Set<string>()

  // 1. Infer from observed tables and grids
  if (observation) {
    const flatNodes = flatten(observation.root)
    const tables = flatNodes.filter(n => n.role === "table" || n.role === "grid" || n.nativeClass?.includes("table"))
    for (const tbl of tables) {
      const thNodes = flatten(tbl).filter(n => n.role === "columnheader" || n.role === "header")
      const colNames = thNodes.map(h => labelOf(h).trim()).filter(Boolean)

      const title = tbl.name || tbl.testId || observation.app.title || "Record"
      let entityName = "Record"
      if (/inventory|product|catalog/i.test(title)) entityName = "Product"
      else if (/lead|crm|contact/i.test(title)) entityName = "Lead"
      else if (/team|user|member/i.test(title)) entityName = "TeamMember"
      else if (/order|invoice/i.test(title)) entityName = "Order"
      else if (/booking|flight/i.test(title)) entityName = "Booking"
      else if (/task|issue|ticket/i.test(title)) entityName = "Task"

      if (!seen.has(entityName.toLowerCase())) {
        seen.add(entityName.toLowerCase())
        entities.push({
          name: entityName,
          identifierFields: colNames.filter(c => /id|name|email|sku|code/i.test(c)),
          observedFields: colNames,
          primaryScreen: observation.app.title ?? "Main",
          provenance: "observed",
        })
      }
    }

    // 2. Infer from forms
    for (const f of forms) {
      const fieldNames = f.rules.map(r => r.name ?? r.fieldId)
      let entityName = "FormEntity"
      if (f.rules.some(r => /prod|item|inventory/i.test(r.fieldId))) entityName = "Product"
      else if (f.rules.some(r => /passenger|flight|origin|dest/i.test(r.fieldId))) entityName = "Booking"
      else if (f.rules.some(r => /lead|company|phone/i.test(r.fieldId))) entityName = "Lead"
      else if (f.rules.some(r => /user|email|password/i.test(r.fieldId))) entityName = "User"

      if (!seen.has(entityName.toLowerCase())) {
        seen.add(entityName.toLowerCase())
        entities.push({
          name: entityName,
          identifierFields: fieldNames.filter(c => /id|name|email|code/i.test(c)),
          observedFields: fieldNames,
          primaryScreen: f.screen,
          provenance: f.provenance,
        })
      }
    }
  }

  // 3. Fallback from source intelligence if empty
  if (entities.length === 0 && appModel?.screens) {
    for (const s of appModel.screens) {
      if (/product|catalog/i.test(s.name)) {
        entities.push({ name: "Product", identifierFields: ["id", "name"], observedFields: ["name", "price"], provenance: "source_derived" })
      } else if (/lead/i.test(s.name)) {
        entities.push({ name: "Lead", identifierFields: ["id", "email"], observedFields: ["name", "email", "status"], provenance: "source_derived" })
      }
    }
  }

  return entities
}

/**
 * Discovers entity relationships (e.g. Order -> Customer, Product -> Category).
 */
export function discoverEntityRelationships(
  entities: BusinessEntity[],
  forms: KnowledgeForm[] = [],
  _observation?: Observation,
): EntityRelationship[] {
  const relationships: EntityRelationship[] = []

  for (const ent of entities) {
    for (const f of ent.observedFields) {
      if (/category/i.test(f)) {
        relationships.push({
          fromEntity: ent.name,
          toEntity: "Category",
          cardinality: "one_to_many",
          foreignKeyField: f,
          description: `${ent.name} belongs to Category`,
          provenance: ent.provenance,
        })
      }
      if (/customer|user|supplier|vendor/i.test(f)) {
        relationships.push({
          fromEntity: ent.name,
          toEntity: f.replace(/[^a-zA-Z]/g, ""),
          cardinality: "one_to_many",
          foreignKeyField: f,
          description: `${ent.name} associated with ${f}`,
          provenance: ent.provenance,
        })
      }
      if (/passenger/i.test(f)) {
        relationships.push({
          fromEntity: ent.name,
          toEntity: "Passenger",
          cardinality: "one_to_many",
          foreignKeyField: f,
          description: `${ent.name} has Passenger details`,
          provenance: ent.provenance,
        })
      }
    }
  }

  return relationships
}

/**
 * Transforms an ApplicationKnowledgeModel into executable, regression-ready TestCase objects.
 */
export function generateStatefulSuite(knowledge: ApplicationKnowledgeModel): TestCase[] {
  const cases: TestCase[] = []

  for (const wf of knowledge.workflows) {
    const testCaseInput: TestCaseInput = {
      key: `WF-${wf.category.toUpperCase().slice(0, 4)}-${cases.length + 1}`.replace(/[^A-Za-z0-9-]/g, ""),
      title: wf.title,
      platforms: [knowledge.platform],
      tags: ["stateful", wf.category, wf.priority],
      setup: { launch: true },
      steps: wf.steps.map((s, idx) => ({
        action: s.description,
        do: s.action.startsWith("typeText")
          ? { type: "typeText", text: s.action.match(/"([^"]+)"/)?.[1] ?? "", target: { role: "textbox" } }
          : { type: "tap", target: { role: "button" } },
        expect: s.assertion
          ? [s.assertion]
          : idx === wf.steps.length - 1
            ? [{ kind: "notBlank", minNodes: 3 }, { kind: "appInForeground" }]
            : [{ kind: "appInForeground" }],
      })),
      invariants: wf.invariants.length ? wf.invariants : [{ kind: "noCrash" }, { kind: "no500Errors" }],
      source: "code_intel",
    }
    cases.push(TestCase.parse(testCaseInput))
  }

  return cases
}