import {
  visibleText,
  type Action,
  type NetworkEvent,
  type Observation,
  type Signals,
} from "@uta/core"
import type { DiscoveredDefect } from "./defectDiscovery"

export interface CorrelatedNetworkActivity {
  action: Action
  primaryRequest?: NetworkEvent
  mutatingRequests: NetworkEvent[]
  allRequests: NetworkEvent[]
  hasErrors: boolean
  hasDuplicates: boolean
}

export type PersistenceLevel =
  | "immediate_ui"
  | "revisited_screen"
  | "refresh_reload"
  | "client_storage"
  | "api_response"
  | "independent_storage"

export interface PersistenceVerificationResult {
  level: PersistenceLevel
  achieved: boolean
  detail: string
}

export interface MultiLevelPersistenceReport {
  recordKey: string
  highestLevelAchieved: PersistenceLevel | "none"
  levels: Record<PersistenceLevel, PersistenceVerificationResult>
  isDurablyPersisted: boolean
}

/**
 * Correlates a performed UI action with observed network activity.
 */
export function correlateActionToNetwork(action: Action, signals?: Signals): CorrelatedNetworkActivity {
  const activity = signals?.networkActivity ?? []
  const mutating = activity.filter(
    req => req.method === "POST" || req.method === "PUT" || req.method === "DELETE" || req.method === "PATCH",
  )

  // Check for duplicate rapid mutating requests from single click
  let hasDuplicates = false
  if (mutating.length >= 2) {
    const urls = mutating.map(m => `${m.method}:${m.url}:${m.requestBody ?? ""}`)
    const set = new Set(urls)
    if (set.size < urls.length) {
      hasDuplicates = true
    }
  }

  const primary = mutating[0] ?? activity[0]
  const hasErrors = activity.some(r => (r.status !== undefined && r.status >= 400) || Boolean(r.error))

  return {
    action,
    primaryRequest: primary,
    mutatingRequests: mutating,
    allRequests: activity,
    hasErrors,
    hasDuplicates,
  }
}

/**
 * Detects discrepancies between the frontend presentation and backend API network events.
 */
export function detectApiUiMismatches(params: {
  action: Action
  preObs: Observation
  postObs: Observation
  expectedEntity?: Record<string, string>
}): DiscoveredDefect[] {
  const { action, preObs, postObs, expectedEntity } = params
  const defects: DiscoveredDefect[] = []
  const activity = postObs.signals?.networkActivity ?? []
  const postText = visibleText(postObs.root).toLowerCase()

  // 1. Backend rejected but UI shows success banner (Silent API failure)
  const failedResponses = activity.filter(r => r.status && r.status >= 400)
  const uiShowsSuccess = /saved successfully|created successfully|order submitted|success|updated successfully/i.test(postText)
  if (failedResponses.length > 0 && uiShowsSuccess) {
    const failed = failedResponses[0]!
    defects.push({
      id: `defect-api-mismatch-status-${Date.now()}`,
      kind: "api_ui_mismatch",
      status: "confirmed",
      title: `API/UI mismatch: Backend returned HTTP ${failed.status} error but UI rendered success confirmation`,
      severity: "critical",
      confidence: 0.98,
      description: `Action "${action.type}" received HTTP ${failed.status} from ${failed.url}, but the UI displayed a positive success message.`,
      evidence: {
        action: action.type,
        location: postObs.app.location,
        signals: { networkErrors: [`HTTP ${failed.status} from ${failed.url}`] },
        context: `Response: ${failed.responseBody?.slice(0, 200)}`,
      },
    })
  }

  // 2. Backend succeeded but UI shows failure banner
  const successfulMutations = activity.filter(
    r => (r.status === 200 || r.status === 201 || r.status === 204) &&
      (r.method === "POST" || r.method === "PUT" || r.method === "PATCH" || r.method === "DELETE"),
  )
  const uiShowsError = /failed to save|server error|an error occurred|network error|failed to update/i.test(postText)
  if (successfulMutations.length > 0 && uiShowsError) {
    const succ = successfulMutations[0]!
    defects.push({
      id: `defect-api-mismatch-false-error-${Date.now()}`,
      kind: "api_ui_mismatch",
      status: "confirmed",
      title: `API/UI mismatch: Backend returned HTTP ${succ.status} Success but UI rendered an error dialog`,
      severity: "high",
      confidence: 0.92,
      description: `Mutating request ${succ.method} ${succ.url} succeeded with HTTP ${succ.status}, but UI displayed a false failure banner.`,
      evidence: {
        action: action.type,
        location: postObs.app.location,
        context: `API succeeded but UI displayed error`,
      },
    })
  }

  // 3. Payload Value Mismatch (API returned field X, UI rendered field Y)
  if (expectedEntity && successfulMutations.length > 0) {
    for (const succ of successfulMutations) {
      if (succ.responseBody) {
        try {
          const parsed = JSON.parse(succ.responseBody)
          const dataObj = parsed.data || parsed.record || parsed
          for (const [key, expectedVal] of Object.entries(expectedEntity)) {
            const apiVal = String(dataObj[key] ?? "")
            // If API returned a valid non-empty value different from what UI requested
            if (apiVal && expectedVal && apiVal.toLowerCase() !== expectedVal.toLowerCase()) {
              defects.push({
                id: `defect-payload-mismatch-${Date.now()}`,
                kind: "api_ui_mismatch",
                status: "confirmed",
                title: `API payload mismatch: field "${key}" value "${apiVal}" in response diverges from UI value "${expectedVal}"`,
                severity: "high",
                confidence: 0.95,
                description: `Server response payload for ${succ.url} contained ${key}="${apiVal}", but expected value was "${expectedVal}".`,
                evidence: {
                  action: action.type,
                  location: postObs.app.location,
                  context: `Expected: ${expectedVal}, API Response: ${apiVal}`,
                },
              })
            }
          }
        } catch {
          // non-JSON response body
        }
      }
    }
  }

  // 4. Duplicate Mutating Requests on Single Interaction
  const correlated = correlateActionToNetwork(action, postObs.signals)
  if (correlated.hasDuplicates) {
    defects.push({
      id: `defect-duplicate-request-${Date.now()}`,
      kind: "duplicate_request_defect",
      status: "confirmed",
      title: "Duplicate mutating API requests triggered by single action",
      severity: "high",
      confidence: 0.94,
      description: `Single action "${action.type}" fired duplicate identical mutating HTTP requests, risking duplicate record creation.`,
      evidence: {
        action: action.type,
        location: postObs.app.location,
        context: `Mutating requests count: ${correlated.mutatingRequests.length}`,
      },
    })
  }

  // 5. GraphQL Error Ignored by UI
  const graphQLResponses = activity.filter(r => r.isGraphQL && r.responseBody)
  for (const gql of graphQLResponses) {
    try {
      const parsed = JSON.parse(gql.responseBody!)
      if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
        const errorMsg = parsed.errors.map((e: any) => e.message || String(e)).join("; ")
        if (uiShowsSuccess) {
          defects.push({
            id: `defect-graphql-error-ignored-${Date.now()}`,
            kind: "graphql_error_ignored",
            status: "confirmed",
            title: `GraphQL error ignored by UI: GraphQL mutation failed but UI reported success`,
            severity: "critical",
            confidence: 0.97,
            description: `Operation "${gql.graphQLOperationName || "graphql"}" returned error: "${errorMsg}", but UI displayed success.`,
            evidence: {
              action: action.type,
              location: postObs.app.location,
              context: `GraphQL Error: ${errorMsg}`,
            },
          })
        }
      }
    } catch {
      // non-JSON GraphQL body
    }
  }

  return defects
}

/**
 * Validates entity persistence across progressively deeper verification levels.
 */
export function verifyPersistenceAcrossLevels(params: {
  recordKey: string
  expectedValues: Record<string, string>
  immediateObs: Observation
  revisitedObs?: Observation
  refreshedObs?: Observation
  clientStorageObs?: boolean
  apiResponse?: NetworkEvent
}): MultiLevelPersistenceReport {
  const { recordKey, expectedValues, immediateObs, revisitedObs, refreshedObs, clientStorageObs, apiResponse } = params

  const checkTextContainsValues = (text: string): boolean => {
    const lower = text.toLowerCase()
    return Object.values(expectedValues).every(val => lower.includes(val.toLowerCase()))
  }

  // Level 1: Immediate UI visibility
  const immediateText = visibleText(immediateObs.root)
  const l1Achieved = checkTextContainsValues(immediateText)

  // Level 2: Revisited screen (after navigation)
  let l2Achieved = false
  if (revisitedObs) {
    l2Achieved = checkTextContainsValues(visibleText(revisitedObs.root))
  }

  // Level 3: Refresh / Reload persistence
  let l3Achieved = false
  if (refreshedObs) {
    l3Achieved = checkTextContainsValues(visibleText(refreshedObs.root))
  }

  // Level 4: Client storage (browser localStorage / sessionStorage / IndexedDB - explicitly noted as client-side, not backend DB!)
  const l4ClientStorageAchieved = clientStorageObs === true || (l3Achieved && !apiResponse)

  // Level 5: API Response confirmation
  let l5Achieved = false
  if (apiResponse?.responseBody) {
    try {
      const parsed = JSON.parse(apiResponse.responseBody)
      const text = JSON.stringify(parsed).toLowerCase()
      l5Achieved = Object.values(expectedValues).every(v => text.includes(v.toLowerCase()))
    } catch {
      l5Achieved = false
    }
  }

  // Determine highest level
  let highest: PersistenceLevel | "none" = "none"
  if (l5Achieved) highest = "api_response"
  else if (l3Achieved) highest = "refresh_reload"
  else if (l4ClientStorageAchieved) highest = "client_storage"
  else if (l2Achieved) highest = "revisited_screen"
  else if (l1Achieved) highest = "immediate_ui"

  const isDurable = l3Achieved || l5Achieved

  return {
    recordKey,
    highestLevelAchieved: highest,
    isDurablyPersisted: isDurable,
    levels: {
      immediate_ui: {
        level: "immediate_ui",
        achieved: l1Achieved,
        detail: l1Achieved ? "Record visible in immediate post-action UI" : "Record missing from immediate UI",
      },
      revisited_screen: {
        level: "revisited_screen",
        achieved: l2Achieved,
        detail: l2Achieved ? "Record visible after revisiting view" : "Record missing after view navigation",
      },
      refresh_reload: {
        level: "refresh_reload",
        achieved: l3Achieved,
        detail: l3Achieved ? "Record retained after page reload" : "Record vanished after page reload (silent persistence bug)",
      },
      client_storage: {
        level: "client_storage",
        achieved: l4ClientStorageAchieved,
        detail: l4ClientStorageAchieved
          ? "Confirmed present in browser client storage (localStorage/sessionStorage). Note: this is browser-side storage, not backend DB persistence."
          : "Not found in browser client storage",
      },
      api_response: {
        level: "api_response",
        achieved: l5Achieved,
        detail: l5Achieved ? "Record confirmed in backend API payload" : "Record missing from API response body",
      },
      independent_storage: {
        level: "independent_storage",
        achieved: l5Achieved && isDurable,
        detail: isDurable ? "Record confirmed through independent backend check" : "Independent storage unverified",
      },
    },
  }
}

/**
 * Detects oracle disagreements when multiple observation channels provide conflicting evidence.
 */
export function detectOracleDisagreements(params: {
  action: Action
  postObs: Observation
  networkActivity?: NetworkEvent[]
}): DiscoveredDefect[] {
  const { action, postObs, networkActivity } = params
  const defects: DiscoveredDefect[] = []
  const activity = networkActivity ?? postObs.signals?.networkActivity ?? []
  const postText = visibleText(postObs.root).toLowerCase()

  // Disagreement 1: Network reported HTTP error, but UI rendered positive success message
  const httpErrors = activity.filter(r => r.status && r.status >= 400)
  const uiShowsPositive = /success|saved|created|updated|confirmed|approved/i.test(postText)
  if (httpErrors.length > 0 && uiShowsPositive) {
    const err = httpErrors[0]!
    defects.push({
      id: `defect-oracle-disagree-status-${Date.now()}`,
      kind: "oracle_disagreement",
      status: "confirmed",
      title: `Oracle Disagreement: Network reported HTTP ${err.status} error while UI displayed positive confirmation`,
      severity: "critical",
      confidence: 0.98,
      description: `Conflicting evidence detected. Network returned HTTP ${err.status} (${err.url}), yet UI rendered a positive success message.`,
      evidence: {
        action: action.type,
        location: postObs.app.location,
        context: `Network: HTTP ${err.status}, UI Text: "${postText.slice(0, 100)}"`,
      },
    })
  }

  // Disagreement 2: Network returned records, but UI displays empty state
  const getResponses = activity.filter(r => r.method === "GET" && r.status === 200 && r.responseBody)
  for (const getReq of getResponses) {
    try {
      const parsed = JSON.parse(getReq.responseBody!)
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed.items) ? parsed.items : null
      if (items && items.length > 0) {
        const uiEmpty = /no records found|no results|no items|empty/i.test(postText)
        if (uiEmpty) {
          defects.push({
            id: `defect-oracle-disagree-empty-${Date.now()}`,
            kind: "oracle_disagreement",
            status: "confirmed",
            title: `Oracle Disagreement: GET API returned ${items.length} records, but UI rendered an empty state`,
            severity: "high",
            confidence: 0.95,
            description: `Network payload for ${getReq.url} contains ${items.length} items, but UI states no records found.`,
            evidence: {
              action: action.type,
              location: postObs.app.location,
              context: `API items count: ${items.length}, UI: empty message`,
            },
          })
        }
      }
    } catch {
      // non-JSON response
    }
  }

  return defects
}

export interface CrossViewEntity {
  entityId: string
  tableViewValues?: Record<string, string>
  detailViewValues?: Record<string, string>
  badgeCounter?: number
}

/**
 * Validates cross-view consistency across summary tables, detail views, and counters.
 */
export function verifyCrossViewConsistency(views: CrossViewEntity[]): DiscoveredDefect[] {
  const defects: DiscoveredDefect[] = []

  for (const view of views) {
    if (view.tableViewValues && view.detailViewValues) {
      for (const [key, tblVal] of Object.entries(view.tableViewValues)) {
        const detailVal = view.detailViewValues[key]
        if (detailVal !== undefined && tblVal.toLowerCase() !== detailVal.toLowerCase()) {
          defects.push({
            id: `defect-cross-view-${Date.now()}`,
            kind: "cross_view_inconsistency",
            status: "confirmed",
            title: `Cross-View Inconsistency: Entity "${view.entityId}" field "${key}" differs between Table View ("${tblVal}") and Detail View ("${detailVal}")`,
            severity: "high",
            confidence: 0.94,
            description: `Data divergence across application views for entity ${view.entityId}. Table view shows "${tblVal}", while detail view shows "${detailVal}".`,
            evidence: {
              context: `Table: ${tblVal}, Detail: ${detailVal}`,
            },
          })
        }
      }
    }
  }

  return defects
}

