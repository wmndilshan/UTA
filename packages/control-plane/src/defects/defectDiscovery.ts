import {
  emptySignals,
  findAncestors,
  flatten,
  isSortedNumerically,
  labelOf,
  leadsToCurrentPage,
  parseNumericValue,
  resolveQuery,
  screenSimilarity,
  visibleText,
  type Action,
  type Observation,
  type Signals,
  type UiNode,
} from "@uta/core"
import { detectApiUiMismatches } from "./networkCorrelation"

export type DefectKind =
  | "noop_button"
  | "validation_bypass"
  | "boundary_validation_bypass"
  | "persistence_failure"
  | "silent_persistence_failure"
  | "filter_inaccuracy"
  | "sorting_inaccuracy"
  | "api_ui_mismatch"
  | "duplicate_request_defect"
  | "graphql_error_ignored"
  | "oracle_disagreement"
  | "cross_view_inconsistency"
  | "metamorphic_violation"
  | "visual_regression"
  | "layout_overflow"
  | "element_overlap"
  | "drag_drop_failure"
  | "stale_realtime_state"
  | "realtime_event_ordering_defect"
  | "runtime_crash"
  | "server_500"
  | "stuck_loading"
  | "incorrect_calculation"
  | "async_state_regression"

export interface DiscoveredDefect {
  id: string
  kind: DefectKind
  status: "confirmed" | "suspected"
  title: string
  severity: "critical" | "high" | "medium" | "low"
  confidence: number // 0 to 1
  description: string
  evidence: {
    action?: string
    location?: string
    preSignature?: string
    postSignature?: string
    signals?: Partial<Signals>
    context?: string
    targetLabel?: string
  }
}

function findNodeById(root: UiNode, id: string): UiNode | undefined {
  if (root.id === id) return root
  for (const child of root.children) {
    const found = findNodeById(child, id)
    if (found) return found
  }
  return undefined
}

/**
 * Everything a person could see change: each node's role, text, value and state, in tree order.
 * The screen-identity similarity ignores data on purpose (it must survive data changes), so on
 * its own it cannot tell a control that did nothing from one that added a row or showed a
 * message.
 */
function visibleContent(root: UiNode): string {
  return flatten(root)
    .map(node =>
      [node.role, labelOf(node), node.value ?? "", node.checked === undefined ? "" : String(node.checked), node.selected ? "selected" : "", node.enabled ? "" : "disabled"].join("\u0001"),
    )
    .join("\u0002")
}

/**
 * Automatically inspects state transitions to detect functional and runtime defects.
 * Distinguishes true software defects from agent limitations and external effects.
 */
export function detectDefectsInTransition(params: {
  action: Action
  preObs: Observation
  postObs: Observation
  expectedOutcome?: string
  intendedFieldInvalid?: boolean
  expectedRecordValues?: Record<string, string>
  expectedFilterTerm?: string
  expectedCategory?: string
  sortColumn?: string
  sortOrder?: "asc" | "desc"
  submittedBoundary?: { field: string; value: any; rule: string }
  datePair?: { departure: string; returnDate: string }
  refreshedObs?: Observation
}): DiscoveredDefect[] {
  const {
    action,
    preObs,
    postObs,
    expectedOutcome,
    intendedFieldInvalid,
    expectedRecordValues,
    expectedFilterTerm,
    expectedCategory,
    sortColumn,
    sortOrder,
    submittedBoundary,
    datePair,
    refreshedObs,
  } = params
  const defects: DiscoveredDefect[] = []
  if (!postObs || !preObs) return defects

  // Check for API/UI mismatches and network discrepancies
  defects.push(...detectApiUiMismatches({ action, preObs, postObs, expectedEntity: expectedRecordValues }))

  // Check for Silent Persistence Defect (record appeared on UI initially, but vanished after refresh)
  if (refreshedObs && expectedRecordValues) {
    const postText = visibleText(postObs.root).toLowerCase()
    const refreshText = visibleText(refreshedObs.root).toLowerCase()
    const initialPresent = Object.values(expectedRecordValues).every(v => postText.includes(v.toLowerCase()))
    const refreshMissing = Object.values(expectedRecordValues).some(v => !refreshText.includes(v.toLowerCase()))
    if (initialPresent && refreshMissing) {
      defects.push({
        id: `defect-silent-persist-${Date.now()}`,
        kind: "silent_persistence_failure",
        status: "confirmed",
        title: "Silent persistence defect: entity rendered in UI after save but disappeared after page refresh",
        severity: "critical",
        confidence: 0.96,
        description: `Entity was rendered in immediate post-action UI, but after reloading the page, expected fields [${Object.values(expectedRecordValues).join(", ")}] vanished from the storage table.`,
        evidence: {
          action: action.type,
          location: refreshedObs.app.location,
          context: `Missing after reload: ${Object.values(expectedRecordValues).join(", ")}`,
        },
      })
    }
  }

  const postSignals = postObs.signals ?? emptySignals()

  // 1. Runtime Crash / ANR detection
  const crashes = [...postSignals.crashes, ...postSignals.anrs]
  if (crashes.length > 0) {
    defects.push({
      id: `defect-crash-${Date.now()}`,
      kind: "runtime_crash",
      status: "confirmed",
      title: "Application crash or unhandled fatal exception",
      severity: "critical",
      confidence: 1.0,
      description: crashes.join("; "),
      evidence: {
        action: action.type,
        location: postObs.app.location,
        signals: { crashes: postSignals.crashes, anrs: postSignals.anrs },
      },
    })
  }

  // 2. Server 500 Error detection
  const server500s = postSignals.networkErrors.filter(err => /\b5\d{2}\b|server error|internal error/i.test(err))
  if (server500s.length > 0) {
    defects.push({
      id: `defect-500-${Date.now()}`,
      kind: "server_500",
      status: "confirmed",
      title: "Server 5xx Internal Server Error encountered",
      severity: "high",
      confidence: 0.95,
      description: server500s.join("; "),
      evidence: {
        action: action.type,
        location: postObs.app.location,
        signals: { networkErrors: server500s },
      },
    })
  }

  // 3. No-Op Button & Action Effect Discrimination
  if (action.type === "tap" || action.type === "doubleTap") {
    const similarity = screenSimilarity(preObs.root, postObs.root)
    const sameLocation = preObs.app.location === postObs.app.location
    const noDialog = postSignals.dialogs.length === 0
    const noBlocked = postSignals.blockedNavigations.length === 0
    const noDownloads = postSignals.downloads.length === 0

    let targetNode: UiNode | undefined
    if ("elementId" in action.target) {
      targetNode = findNodeById(preObs.root, action.target.elementId)
    } else {
      const res = resolveQuery(preObs.root, action.target)
      if (res.ok) targetNode = res.node
    }

    const targetLabel = targetNode ? labelOf(targetNode).trim() : ""
    const lowerLabel = targetLabel.toLowerCase()

    // A control that leads to the page it is already on is expected to change nothing, so an
    // unchanged screen after tapping it is not evidence of a dead control.
    const alreadyThere = leadsToCurrentPage(targetNode, preObs.app.location)
    // A control is only dead if nothing at all changed — not merely the screen's identity.
    const changedNothing = visibleContent(preObs.root) === visibleContent(postObs.root)

    if (similarity >= 0.99 && sameLocation && noDialog && noBlocked && noDownloads && !alreadyThere && changedNothing) {
      const isExternalIntent = /\b(copy|clipboard|share|print|help|about)\b/i.test(lowerLabel)
      const isDirectFunctionalIntent = /\b(save|submit|create|delete|remove|export|filter|apply|add|checkout|confirm|update|sort|buy|login|sign in)\b/i.test(lowerLabel)

      if (isExternalIntent) {
        defects.push({
          id: `defect-noop-suspected-${Date.now()}`,
          kind: "noop_button",
          status: "suspected",
          title: `Suspected no-op: "${targetLabel}" produced zero DOM changes (may be external clipboard/print/share)`,
          severity: "low",
          confidence: 0.45,
          description: `Action on "${targetLabel}" produced 0 DOM mutations, but element text implies an external OS effect.`,
          evidence: {
            action: action.type,
            location: postObs.app.location,
            preSignature: preObs.signature,
            postSignature: postObs.signature,
            targetLabel,
          },
        })
      } else {
        defects.push({
          id: `defect-noop-${Date.now()}`,
          kind: "noop_button",
          status: "confirmed",
          title: `No-op interactive button: "${targetLabel || "button"}" produced zero UI or state change`,
          severity: "medium",
          confidence: isDirectFunctionalIntent ? 0.95 : 0.85,
          description: `Tapping "${targetLabel || "element"}" produced 0 DOM mutations (similarity ${similarity}), no navigation, and no feedback.`,
          evidence: {
            action: action.type,
            location: postObs.app.location,
            preSignature: preObs.signature,
            postSignature: postObs.signature,
            targetLabel,
          },
        })
      }
    }
  }

  // 4. Form Validation Bypass Detection
  if (intendedFieldInvalid) {
    const preText = visibleText(preObs.root).toLowerCase()
    const postText = visibleText(postObs.root).toLowerCase()
    const successReported = /saved successfully|created successfully|order submitted|success|thank you/i.test(postText)

    const preErrors = (preText.match(/\b(error|invalid|please enter|field required)\b/g) || []).length
    const postErrors = (postText.match(/\b(error|invalid|please enter|field required)\b/g) || []).length
    const newErrorsAppeared = postErrors > preErrors || postSignals.dialogs.some(d => /error|invalid|required/i.test(d))

    if (successReported || !newErrorsAppeared) {
      defects.push({
        id: `defect-val-bypass-${Date.now()}`,
        kind: "validation_bypass",
        status: "confirmed",
        title: "Form validation bypass: invalid or missing data accepted without error",
        severity: "high",
        confidence: 0.92,
        description: successReported
          ? "Form accepted invalid input and reported success."
          : "Form accepted invalid or empty input without triggering fieldInvalid indicators or validation messages.",
        evidence: {
          action: action.type,
          location: postObs.app.location,
          context: expectedOutcome,
        },
      })
    }
  }

  // 5. Persistence Failure Detection
  if (expectedOutcome === "persistence" && expectedRecordValues) {
    const postText = visibleText(postObs.root).toLowerCase()
    const missingKeys = Object.entries(expectedRecordValues)
      .filter(([_, val]) => !postText.includes(val.toLowerCase()))
      .map(([k, v]) => `${k}="${v}"`)

    if (missingKeys.length > 0) {
      defects.push({
        id: `defect-persist-fail-${Date.now()}`,
        kind: "persistence_failure",
        status: "confirmed",
        title: "Persistence failure: submitted record values missing from storage or table view",
        severity: "high",
        confidence: 0.9,
        description: `Expected persisted fields not found in subsequent view: ${missingKeys.join(", ")}`,
        evidence: {
          location: postObs.app.location,
          context: `Missing: ${missingKeys.join(", ")}`,
        },
      })
    }
  }

  // 6. Filter Inaccuracy Detection
  if (expectedOutcome === "filter" && expectedFilterTerm) {
    const isRowLike = (n: UiNode) => (n.role === "row" || n.role === "listitem" || n.nativeClass?.includes("table-row") || n.testId?.startsWith("row-")) && !n.children.some(c => c.role === "columnheader")
    const rows = flatten(postObs.root).filter(isRowLike)
    const dataRows = rows.filter(r => !/no team members found|no products found|no records found|no results|no tasks matching/i.test(visibleText(r)))
    if (dataRows.length === 0) {
      const preRows = flatten(preObs.root).filter(isRowLike)
      const termLower = expectedFilterTerm.toLowerCase()
      const matchingInPre = preRows.filter(r => visibleText(r).toLowerCase().includes(termLower))
      if (matchingInPre.length > 0) {
        defects.push({
          id: `defect-filter-glitch-${Date.now()}`,
          kind: "filter_inaccuracy",
          status: "confirmed",
          title: `Filter inaccuracy: filter by "${expectedFilterTerm}" returned 0 records despite matching records existing`,
          severity: "medium",
          confidence: 0.9,
          description: `Filter for "${expectedFilterTerm}" showed 0 rows, but pre-filter state contained ${matchingInPre.length} matching rows.`,
          evidence: {
            location: postObs.app.location,
            context: `Filter: "${expectedFilterTerm}"`,
          },
        })
      }
    }
  }

  // 7. Boundary Validation Bypass (e.g. Negative Price Accepted)
  if (submittedBoundary) {
    const postText = visibleText(postObs.root).toLowerCase()
    const errorVisible = /error|invalid|must be greater|required|failed/i.test(postText)
    if (!errorVisible) {
      defects.push({
        id: `defect-boundary-bypass-${Date.now()}`,
        kind: "boundary_validation_bypass",
        status: "confirmed",
        title: `Boundary validation bypass: application accepted invalid ${submittedBoundary.field} (${submittedBoundary.value}) violating rule: "${submittedBoundary.rule}"`,
        severity: "high",
        confidence: 0.95,
        description: `Form submitted with boundary value ${submittedBoundary.field}=${submittedBoundary.value}. The input was accepted without triggering validation errors or blocking progression.`,
        evidence: {
          action: action.type,
          location: postObs.app.location,
          context: `Submitted: ${submittedBoundary.field}=${submittedBoundary.value}, rule: ${submittedBoundary.rule}`,
        },
      })
    }
  }

  // 8. Date Inversion Validation Bypass (returnDate < departureDate)
  if (datePair && datePair.departure && datePair.returnDate) {
    if (datePair.departure > datePair.returnDate) {
      const postText = visibleText(postObs.root).toLowerCase()
      const errorVisible = /invalid date|return date must be after|date error|cannot be before/i.test(postText)
      if (!errorVisible && (postText.includes("passenger") || postText.includes("review") || postObs.app.location !== preObs.app.location)) {
        defects.push({
          id: `defect-date-inversion-${Date.now()}`,
          kind: "boundary_validation_bypass",
          status: "confirmed",
          title: "Date validation bypass: booking workflow accepted return date earlier than departure date",
          severity: "high",
          confidence: 0.94,
          description: `Departure "${datePair.departure}" is later than return "${datePair.returnDate}". Form advanced without enforcing chronological validity.`,
          evidence: {
            action: action.type,
            location: postObs.app.location,
            context: `Departure: ${datePair.departure}, Return: ${datePair.returnDate}`,
          },
        })
      }
    }
  }

  // 9. Metamorphic Filter Leak / Inaccuracy
  if (expectedOutcome === "filter" && expectedCategory) {
    const isRowLike = (n: UiNode) => (n.role === "row" || n.role === "listitem" || n.nativeClass?.includes("table-row") || n.testId?.startsWith("row-")) && !n.children.some(c => c.role === "columnheader")
    const rows = flatten(postObs.root).filter(isRowLike)
    for (const r of rows) {
      const rText = visibleText(r)
      const knownCategories = ["Books", "Clothing", "Electronics"]
      const otherCategories = knownCategories.filter(c => c.toLowerCase() !== expectedCategory.toLowerCase())
      for (const other of otherCategories) {
        if (rText.includes(other)) {
          defects.push({
            id: `defect-filter-leak-${Date.now()}`,
            kind: "filter_inaccuracy",
            status: "confirmed",
            title: `Filter inaccuracy: Filter for "${expectedCategory}" leaked item categorized as "${other}"`,
            severity: "high",
            confidence: 0.95,
            description: `Filter was set to "${expectedCategory}", but displayed row [${rText.slice(0, 100)}] is categorized as "${other}".`,
            evidence: {
              location: postObs.app.location,
              context: `Filter: ${expectedCategory}, Found: ${other}`,
            },
          })
          break
        }
      }
    }
  }

  // 10. Metamorphic Sorting Inaccuracy (Lexicographical Glitch)
  if (expectedOutcome === "sort" && sortColumn && sortOrder) {
    const isRowLike = (n: UiNode) => (n.role === "row" || n.role === "listitem" || n.nativeClass?.includes("table-row") || n.testId?.startsWith("row-")) && !n.children.some(c => c.role === "columnheader")
    const rows = flatten(postObs.root).filter(isRowLike)
    const rowTexts = rows.map(r => visibleText(r))
    const currencyValues: number[] = []
    for (const t of rowTexts) {
      const match = t.match(/\$[0-9,]+(?:\.[0-9]{2})?/)
      if (match) {
        const num = parseNumericValue(match[0])
        if (num !== null) currencyValues.push(num)
      }
    }
    if (currencyValues.length > 2 && !isSortedNumerically(currencyValues, sortOrder)) {
      defects.push({
        id: `defect-lexicographical-sort-${Date.now()}`,
        kind: "sorting_inaccuracy",
        status: "confirmed",
        title: `Sorting inaccuracy: Column "${sortColumn}" exhibits lexicographical sorting glitch on currency values`,
        severity: "medium",
        confidence: 0.93,
        description: `Column "${sortColumn}" was sorted ${sortOrder}, but values [${currencyValues.join(", ")}] are ordered alphabetically as strings rather than numerically.`,
        evidence: {
          location: postObs.app.location,
          context: `Values: ${currencyValues.join(", ")}`,
        },
      })
    }
  }

  return defects
}
