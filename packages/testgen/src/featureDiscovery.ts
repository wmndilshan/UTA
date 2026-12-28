import {
  discoverCollections,
  flatten,
  isInteractive,
  labelOf,
  type FactProvenance,
  type Observation,
  type UiNode,
} from "@uta/core"
import type { AppModel } from "@uta/code-intel"

export type FeatureCategory =
  | "auth"
  | "crud"
  | "search_filter"
  | "pagination"
  | "forms"
  | "tables"
  | "dialogs"
  | "settings"
  | "file_transfer"
  | "navigation"

export interface DiscoveredFeature {
  id: string
  name: string
  category: FeatureCategory
  screen: string
  confidence: number
  verified: boolean
  provenance: FactProvenance
  elementIds: string[]
  description: string
}

export type ObjectiveCategory =
  | "positive"
  | "negative"
  | "boundary"
  | "state_transition"
  | "recovery"

export interface TestObjective {
  id: string
  featureId: string
  title: string
  category: ObjectiveCategory
  priority: "critical" | "high" | "medium" | "low"
  preconditions: string[]
  expectedBehavior: string
  isHypothesis: boolean
}

export interface FeatureDiscoveryResult {
  features: DiscoveredFeature[]
  objectives: TestObjective[]
  coverage: {
    totalFeatures: number
    featuresByCategory: Record<FeatureCategory, number>
    objectivesByCategory: Record<ObjectiveCategory, number>
  }
}

const CATEGORY_KEYWORDS: Record<FeatureCategory, RegExp> = {
  auth: /\b(sign in|log in|login|sign out|logout|register|sign up|password|forgot password|auth)\b/i,
  crud: /\b(add|new|create|edit|update|modify|delete|remove|save|discard|cancel)\b/i,
  search_filter: /\b(search|find|filter|query|sort|clear search|filter by)\b/i,
  pagination: /\b(next|prev|previous|page|load more|first|last)\b/i,
  forms: /\b(submit|send|form|field|input|apply|continue|save)\b/i,
  tables: /\b(table|row|column|grid|items|list|records|catalog)\b/i,
  dialogs: /\b(modal|dialog|confirm|alert|popup|prompt)\b/i,
  settings: /\b(settings|preferences|toggle|switch|dark mode|theme|profile)\b/i,
  file_transfer: /\b(upload|download|attach|file|import|export)\b/i,
  navigation: /\b(home|menu|nav|back|tab|dashboard|explore)\b/i,
}

/**
 * Discovers testable functionality from live UI observations and static code intelligence.
 * Categorizes features into testable domains and generates structured test objectives.
 */
export function discoverFeatures(
  observations: Observation | Observation[],
  appModel?: AppModel
): FeatureDiscoveryResult {
  const obsList = Array.isArray(observations) ? observations : [observations]
  const features: DiscoveredFeature[] = []
  const objectives: TestObjective[] = []
  const seenFeatureKeys = new Set<string>()

  // 1. Analyze live UI nodes from observations
  for (const obs of obsList) {
    const screenName = obs.app.title || obs.app.location || "MainScreen"
    const nodes = flatten(obs.root)

    // Check for Search & Filter
    const searchInputs = nodes.filter(
      n => n.role === "searchbox" || (n.role === "textbox" && /search|query|find/i.test([n.name, n.text, n.testId].join(" ")))
    )
    if (searchInputs.length > 0) {
      const key = `${screenName}-search`
      if (!seenFeatureKeys.has(key)) {
        seenFeatureKeys.add(key)
        const feat: DiscoveredFeature = {
          id: `feat-search-${features.length + 1}`,
          name: "Search & Query",
          category: "search_filter",
          screen: screenName,
          confidence: 0.95,
          verified: true,
          provenance: "observed",
          elementIds: searchInputs.map(n => n.id),
          description: "Search filter input allowing dynamic keyword lookup",
        }
        features.push(feat)
        objectives.push(
          {
            id: `obj-${feat.id}-pos`,
            featureId: feat.id,
            title: "Search for valid existing query and verify matching results",
            category: "positive",
            priority: "high",
            preconditions: ["Catalog contains existing entries"],
            expectedBehavior: "Only entries matching search query are displayed",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-neg`,
            featureId: feat.id,
            title: "Search for nonexistent query and verify empty state / no results",
            category: "negative",
            priority: "medium",
            preconditions: [],
            expectedBehavior: "Empty results indicator or zero items displayed without crashing",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-bound`,
            featureId: feat.id,
            title: "Search with special characters and edge-case strings",
            category: "boundary",
            priority: "medium",
            preconditions: [],
            expectedBehavior: "Search handles input safely without script injection or unhandled errors",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-recov`,
            featureId: feat.id,
            title: "Clear search query and verify full unfiltered list is restored",
            category: "recovery",
            priority: "high",
            preconditions: ["Active search query applied"],
            expectedBehavior: "All initial catalog items return to view",
            isHypothesis: false,
          }
        )
      }
    }

    // Check for Auth Controls
    const authNodes = nodes.filter(
      n => isInteractive(n) && CATEGORY_KEYWORDS.auth.test(labelOf(n))
    )
    const hasPassword = nodes.some(n => n.role === "textbox" && (n.nativeClass?.includes("password") || /password/i.test(n.name ?? "")))
    if (authNodes.length > 0 || hasPassword) {
      const key = `${screenName}-auth`
      if (!seenFeatureKeys.has(key)) {
        seenFeatureKeys.add(key)
        const feat: DiscoveredFeature = {
          id: `feat-auth-${features.length + 1}`,
          name: "User Authentication",
          category: "auth",
          screen: screenName,
          confidence: 0.9,
          verified: true,
          provenance: "observed",
          elementIds: authNodes.map(n => n.id),
          description: "Authentication login/logout or account access controls",
        }
        features.push(feat)
        objectives.push(
          {
            id: `obj-${feat.id}-pos`,
            featureId: feat.id,
            title: "Sign in with valid user credentials and verify session authenticated",
            category: "positive",
            priority: "critical",
            preconditions: ["Valid user credentials available"],
            expectedBehavior: "User logged in and redirected to authorized destination",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-neg`,
            featureId: feat.id,
            title: "Attempt sign in with invalid password and verify rejection",
            category: "negative",
            priority: "critical",
            preconditions: [],
            expectedBehavior: "Access denied with visible error message; no session created",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-bound`,
            featureId: feat.id,
            title: "Submit login with empty credentials and verify client validation",
            category: "boundary",
            priority: "high",
            preconditions: [],
            expectedBehavior: "Validation error highlighted without network submission",
            isHypothesis: false,
          }
        )
      }
    }

    // Check for Tables / Dynamic Lists
    const tableNodes = nodes.filter(n => n.role === "table" || n.role === "grid" || n.role === "row")
    if (tableNodes.length > 0 || nodes.filter(n => n.role === "listitem").length >= 3) {
      const key = `${screenName}-table`
      if (!seenFeatureKeys.has(key)) {
        seenFeatureKeys.add(key)
        const feat: DiscoveredFeature = {
          id: `feat-table-${features.length + 1}`,
          name: "Data Table / Collection",
          category: "tables",
          screen: screenName,
          confidence: 0.85,
          verified: true,
          provenance: "observed",
          elementIds: tableNodes.map(n => n.id).slice(0, 10),
          description: "Tabular data presentation with rows and columns",
        }
        features.push(feat)
        objectives.push(
          {
            id: `obj-${feat.id}-pos-sort`,
            featureId: feat.id,
            title: "Sort table columns and verify ascending/descending order",
            category: "positive",
            priority: "medium",
            preconditions: ["Table contains multiple rows with comparable values"],
            expectedBehavior: "Rows reorder correctly matching clicked sort column",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-state-filter`,
            featureId: feat.id,
            title: "Filter table and verify data consistency across views",
            category: "state_transition",
            priority: "high",
            preconditions: ["Filter controls present"],
            expectedBehavior: "Row count updates to display only matching entities",
            isHypothesis: false,
          }
        )
      }
    }

    // Check for Pagination
    const pageNodes = nodes.filter(
      n => isInteractive(n) && CATEGORY_KEYWORDS.pagination.test(labelOf(n))
    )
    if (pageNodes.length > 0) {
      const key = `${screenName}-pagination`
      if (!seenFeatureKeys.has(key)) {
        seenFeatureKeys.add(key)
        const feat: DiscoveredFeature = {
          id: `feat-page-${features.length + 1}`,
          name: "List Pagination",
          category: "pagination",
          screen: screenName,
          confidence: 0.9,
          verified: true,
          provenance: "observed",
          elementIds: pageNodes.map(n => n.id),
          description: "Multi-page navigation controls for large data sets",
        }
        features.push(feat)
        objectives.push(
          {
            id: `obj-${feat.id}-pos-next`,
            featureId: feat.id,
            title: "Advance to next page and verify distinct items appear",
            category: "positive",
            priority: "medium",
            preconditions: ["Multiple pages of records exist"],
            expectedBehavior: "Next page items rendered and active page indicator advances",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-recov-prev`,
            featureId: feat.id,
            title: "Return to previous page and verify original items restored",
            category: "recovery",
            priority: "medium",
            preconditions: ["Currently on page 2 or greater"],
            expectedBehavior: "Previous page items restored accurately",
            isHypothesis: false,
          }
        )
      }
    }

    // Check for Forms & Inputs
    const formFields = nodes.filter(
      n => n.role === "textbox" || n.role === "combobox" || n.role === "checkbox" || n.role === "radio"
    )
    const submitBtn = nodes.find(
      n => isInteractive(n) && /submit|save|create|add|send/i.test(labelOf(n))
    )
    if (formFields.length >= 2 || (formFields.length >= 1 && submitBtn)) {
      const key = `${screenName}-form`
      if (!seenFeatureKeys.has(key)) {
        seenFeatureKeys.add(key)
        const feat: DiscoveredFeature = {
          id: `feat-form-${features.length + 1}`,
          name: "Data Entry Form",
          category: "forms",
          screen: screenName,
          confidence: 0.9,
          verified: true,
          provenance: "observed",
          elementIds: [...formFields.map(n => n.id), ...(submitBtn ? [submitBtn.id] : [])],
          description: "Data entry form with interactive input fields and submission action",
        }
        features.push(feat)
        objectives.push(
          {
            id: `obj-${feat.id}-pos-submit`,
            featureId: feat.id,
            title: "Submit form with valid information and verify successful creation",
            category: "positive",
            priority: "critical",
            preconditions: ["Valid synthetic test values ready"],
            expectedBehavior: "Form accepts input, processes successfully, and indicates completion",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-neg-required`,
            featureId: feat.id,
            title: "Omit required mandatory fields and verify validation prevention",
            category: "negative",
            priority: "critical",
            preconditions: [],
            expectedBehavior: "Validation error displayed on empty mandatory field; submission halted",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-bound-overflow`,
            featureId: feat.id,
            title: "Input boundary max-length and special characters into form fields",
            category: "boundary",
            priority: "high",
            preconditions: [],
            expectedBehavior: "Field clamps or validates boundary input without corrupting state",
            isHypothesis: false,
          }
        )
      }
    }

    // Check for CRUD Operations
    const crudNodes = nodes.filter(
      n => isInteractive(n) && CATEGORY_KEYWORDS.crud.test(labelOf(n))
    )
    if (crudNodes.length > 0) {
      const key = `${screenName}-crud`
      if (!seenFeatureKeys.has(key)) {
        seenFeatureKeys.add(key)
        const feat: DiscoveredFeature = {
          id: `feat-crud-${features.length + 1}`,
          name: "Entity Lifecycle (CRUD)",
          category: "crud",
          screen: screenName,
          confidence: 0.85,
          verified: true,
          provenance: "observed",
          elementIds: crudNodes.map(n => n.id),
          description: "Actions to create, edit, update, or remove domain entities",
        }
        features.push(feat)
        objectives.push(
          {
            id: `obj-${feat.id}-state-persist`,
            featureId: feat.id,
            title: "Create or edit entity and verify data persists across page reload",
            category: "state_transition",
            priority: "critical",
            preconditions: ["Active entity available to edit"],
            expectedBehavior: "Updated values survive page refresh and re-navigation",
            isHypothesis: false,
          },
          {
            id: `obj-${feat.id}-recov-cancel`,
            featureId: feat.id,
            title: "Cancel entity modification and verify original state is preserved",
            category: "recovery",
            priority: "medium",
            preconditions: ["Form opened with modifications in progress"],
            expectedBehavior: "Discarding changes restores initial entity values without saving",
            isHypothesis: false,
          }
        )
      }
    }
  }

  // 1b. Collections of records, read from structure alone. A table, list or card group is a
  // feature whatever language its labels are in, and so is the way from a record to its detail.
  for (const obs of obsList) {
    const screenName = obs.app.title || obs.app.location || "MainScreen"
    for (const [position, collection] of discoverCollections(obs.root).entries()) {
      const key = `${screenName}-collection-${position}`
      if (seenFeatureKeys.has(key)) continue
      seenFeatureKeys.add(key)
      const identified = collection.records.filter(record => record.ambiguity === "none")
      const by = [...new Set(identified.map(record => record.identity))].join(", ") || "nothing observed"
      const feat: DiscoveredFeature = {
        id: `feat-collection-${features.length + 1}`,
        name: collection.label ? `Record collection "${collection.label}"` : `Record collection (${collection.kind})`,
        category: "tables",
        screen: screenName,
        confidence: collection.confidence,
        verified: true,
        provenance: "observed",
        elementIds: collection.records.slice(0, 10).map(record => record.nodeId),
        description:
          `${collection.kind} with ${collection.records.length} record(s) on screen, ${identified.length} identifiable by ${by}` +
          `${collection.virtualized ? "; only a window of it is rendered" : ""}`,
      }
      features.push(feat)
      objectives.push({
        id: `obj-${feat.id}-open`,
        featureId: feat.id,
        title: "Open identified records and verify each detail shows the record",
        category: "positive",
        priority: "high",
        preconditions: [],
        expectedBehavior: "The detail shows the record's title and the listing values it repeats",
        isHypothesis: false,
      })
      const ways = [...new Set(collection.records.flatMap(record => (record.open ? [record.open.basis] : [])))]
      if (ways.length > 0) {
        features.push({
          id: `feat-record-detail-${features.length + 1}`,
          name: "Open a record's detail",
          category: "navigation",
          screen: screenName,
          confidence: 0.9,
          verified: false,
          provenance: "observed",
          elementIds: [...new Set(collection.records.flatMap(record => (record.open ? [record.open.nodeId] : [])))].slice(0, 10),
          description: `${collection.records.filter(record => record.open).length} record(s) offer a read-only way to a detail (${ways.join(", ")})`,
        })
      }
      const search = collection.filters.filter(filter => filter.kind === "search")
      if (search.length > 0) {
        features.push({
          id: `feat-collection-search-${features.length + 1}`,
          name: "Search within a collection",
          category: "search_filter",
          screen: screenName,
          confidence: 0.9,
          verified: false,
          provenance: "observed",
          elementIds: search.map(filter => filter.nodeId),
          description: "A search field is on screen together with a collection of records",
        })
      }
    }
  }

  // 2. Ingest static AppModel features if available
  if (appModel) {
    for (const form of appModel.forms) {
      const key = `${form.screen ?? "Static"}-appmodel-form`
      if (!seenFeatureKeys.has(key)) {
        seenFeatureKeys.add(key)
        const feat: DiscoveredFeature = {
          id: `feat-ast-form-${features.length + 1}`,
          name: `Form on ${form.screen ?? "View"}`,
          category: "forms",
          screen: form.screen ?? "Unknown",
          confidence: 0.95,
          verified: false,
          provenance: "source_derived",
          elementIds: form.fields.map(f => f.testId || f.name || "").filter(Boolean),
          description: `Static AST form with ${form.fields.length} declared fields`,
        }
        features.push(feat)
      }
    }
  }

  // Calculate coverage summary
  const featuresByCategory: Record<FeatureCategory, number> = {
    auth: 0,
    crud: 0,
    search_filter: 0,
    pagination: 0,
    forms: 0,
    tables: 0,
    dialogs: 0,
    settings: 0,
    file_transfer: 0,
    navigation: 0,
  }
  for (const f of features) {
    featuresByCategory[f.category] = (featuresByCategory[f.category] || 0) + 1
  }

  const objectivesByCategory: Record<ObjectiveCategory, number> = {
    positive: 0,
    negative: 0,
    boundary: 0,
    state_transition: 0,
    recovery: 0,
  }
  for (const obj of objectives) {
    objectivesByCategory[obj.category] = (objectivesByCategory[obj.category] || 0) + 1
  }

  return {
    features,
    objectives,
    coverage: {
      totalFeatures: features.length,
      featuresByCategory,
      objectivesByCategory,
    },
  }
}

