/**
 * Phase 15: cross-layer UI ↔ API correlation helpers (evidence-grounded).
 */
import type { Action, NetworkEvent, Observation, Signals } from "@uta/core"
import { correlateActionToNetwork, detectApiUiMismatches } from "../defects/networkCorrelation"
import type { DiscoveredDefect } from "../defects/defectDiscovery"
import type { ApiProbeCheck, ApiProbeRequest, ApiTestResult } from "@uta/tools"

export interface CrossLayerFinding {
  kind: "ui_success_api_fail" | "api_ok_ui_stale" | "duplicate_mutation" | "validation_mismatch" | "api_contract"
  confidence: "CONFIRMED" | "SUSPECTED" | "INCONCLUSIVE"
  summary: string
  evidence: string[]
  relatedEndpoint?: string
  /** An API probe's request line, the rule it held the application to, and what it observed. */
  request?: { method: string; path: string }
  businessRule?: string
  detail?: string
  /** The probe's exact requests and its check, so it can be replayed as a regression. */
  probe?: { requests: ApiProbeRequest[]; check: ApiProbeCheck }
}

export function analyzeCrossLayer(params: {
  action: Action
  preObs: Observation
  postObs: Observation
  signals?: Signals
  expectedEntity?: Record<string, string>
}): { network: ReturnType<typeof correlateActionToNetwork>; defects: DiscoveredDefect[]; findings: CrossLayerFinding[] } {
  const network = correlateActionToNetwork(params.action, params.signals)
  const defects = detectApiUiMismatches({
    action: params.action,
    preObs: params.preObs,
    postObs: params.postObs,
    expectedEntity: params.expectedEntity,
  })
  const findings: CrossLayerFinding[] = []

  if (network.hasDuplicates) {
    findings.push({
      kind: "duplicate_mutation",
      confidence: "SUSPECTED",
      summary: "Multiple identical mutating requests observed for a single action",
      evidence: network.mutatingRequests.map(r => `${r.method} ${r.url} status=${r.status}`),
      relatedEndpoint: network.primaryRequest?.url,
    })
  }

  const failedMutations = network.mutatingRequests.filter(r => (r.status ?? 0) >= 400 || r.error)
  const uiText = [
    ...(params.postObs.signals?.dialogs ?? []),
    params.postObs.app?.title ?? "",
    // visible labels often carry success copy
  ].join(" ").toLowerCase()
  const treeSnippet = JSON.stringify(params.postObs.root ?? {}).slice(0, 800).toLowerCase()
  if (failedMutations.length && /success|saved|created|updated/i.test(uiText + treeSnippet)) {
    findings.push({
      kind: "ui_success_api_fail",
      confidence: "CONFIRMED",
      summary: "UI indicates success while mutating API request failed",
      evidence: failedMutations.map(formatNet),
      relatedEndpoint: failedMutations[0]?.url,
    })
  }

  for (const d of defects) {
    findings.push({
      kind: "api_ok_ui_stale",
      confidence: d.status === "confirmed" ? "CONFIRMED" : "SUSPECTED",
      summary: d.title,
      evidence: [d.evidence.context, d.evidence.location, d.description].filter(Boolean) as string[],
    })
  }

  return { network, defects, findings }
}

/** The responses a check reads, by their position among the probe's requests. */
function responsesReadBy(check: ApiProbeCheck): number[] {
  return check.kind === "statusIn" || check.kind === "arithmeticTotal" ? [check.request] : [check.reported, check.read]
}

export function apiResultsToFindings(results: ApiTestResult[]): CrossLayerFinding[] {
  return results
    .filter(r => r.status === "failed")
    .map(r => {
      const requests = r.requests
      const check = r.check
      // Replayable only when every response the check reads was actually recorded.
      const probe = requests && check && responsesReadBy(check).every(index => index >= 0 && index < requests.length) ? { requests, check } : undefined
      return {
        kind: "api_contract" as const,
        confidence: r.confidence === "CONFIRMED" || r.confidence === "SUSPECTED" ? r.confidence : "INCONCLUSIVE",
        summary: `${r.test.title}: ${r.detail}`,
        evidence: [
          `${r.test.method} ${r.test.path}`,
          r.response ? `status=${r.response.status}` : "no response",
          r.detail,
        ],
        relatedEndpoint: r.test.path,
        request: { method: r.test.method, path: r.test.path },
        ...(r.test.businessRule ? { businessRule: r.test.businessRule } : {}),
        detail: r.detail,
        ...(probe ? { probe } : {}),
      }
    })
}

function formatNet(r: NetworkEvent): string {
  return `${r.method} ${r.url} status=${r.status ?? "?"}${r.error ? ` error=${r.error}` : ""}`
}
