import type { NormalizedFailure, NormalizedTestReport } from "@uta/tools"

export type InvestigationStatus =
  | "investigation_complete"
  | "defect_reproduced"
  | "root_cause_probable"
  | "root_cause_confirmed"
  | "regression_generated"
  | "regression_executed"
  | "investigation_blocked"
  | "partial"

export type ChangeCausality =
  | "CORRELATED_CHANGE"
  | "STRONG_REGRESSION_CANDIDATE"
  | "REPRODUCED_REGRESSION"
  | "UNRELATED_CHANGE"
  | "INSUFFICIENT_EVIDENCE"

export interface InvestigationHypothesis {
  id: string
  statement: string
  sourceRefs: Array<{ file: string; line?: number; symbol?: string }>
  supporting: string[]
  contradicting: string[]
  reproductionStrategy: string
  confidence: "hypothesis" | "probable" | "confirmed"
  status: "pending" | "tested" | "supported" | "refuted"
}

export interface ChangeCandidate {
  path: string
  causality: ChangeCausality
  rationale: string
  relatedFailures: string[]
}

export interface RegressionArtifact {
  kind: "node_unit" | "pytest" | "playwright" | "http_api" | "command"
  relativePath: string
  content: string
  verified: boolean
  verificationNotes: string
  redGreen?: { defectiveFails: boolean; correctedPasses: boolean }
}

export interface InvestigationStepRecord {
  id: string
  tool?: string
  action: string
  status: "pending" | "completed" | "blocked" | "skipped"
  detail: string
  at: string
}

export interface FailureInvestigationReport {
  investigationId: string
  objective: string
  repositoryId: string
  revision?: string
  baselineRevision?: string
  environment: Record<string, string>
  status: InvestigationStatus
  steps: InvestigationStepRecord[]
  discovery?: unknown
  selectedTests: Array<{ executable: string; args: string[]; reason: string }>
  testReport?: NormalizedTestReport
  failures: NormalizedFailure[]
  changeCandidates: ChangeCandidate[]
  hypotheses: InvestigationHypothesis[]
  reproductions: Array<{
    command: string
    exitCode: number | null
    reproduced: boolean
    notes: string
  }>
  regressions: RegressionArtifact[]
  memory: {
    priorHits: number
    staleHits: number
    storedIds: string[]
  }
  confirmedFindings: string[]
  uncertainty: string[]
  artifacts: string[]
  /** Phase 15: API / cross-layer results when authorized baseUrl provided. */
  apiTesting?: {
    routeCount: number
    resultsSummary?: string
    findings: Array<{ kind: string; confidence: string; summary: string }>
  }
  summary: string
  startedAt: string
  endedAt: string
  durationMs: number
}
