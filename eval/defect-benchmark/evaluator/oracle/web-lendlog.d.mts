export type OracleVerdict = "reference" | "deviant" | "other"

export interface ReferenceCheck {
  id: string
  dependsOn: string[]
  ok: boolean
  error?: string
}

/** What one defect probe saw. */
export interface ProbeResult {
  observation: string
  verdict: OracleVerdict
}

/** The least of Playwright's chromium the LendLog probes use. */
export interface ChromiumLauncher {
  launch(): Promise<any>
}

export interface LendLogReferenceCheck extends ReferenceCheck {
  run(baseUrl: string): Promise<boolean>
}

export interface LendLogDefectProbe {
  defectId: string
  run(context: { baseUrl: string; chromium: ChromiumLauncher }): Promise<ProbeResult>
}

/** The published rules every healthy build must satisfy. */
export function lendLogReferenceChecks(): LendLogReferenceCheck[]

/** One real-browser probe per labelled defect; each expects a freshly seeded server. */
export function lendLogDefectProbes(): LendLogDefectProbe[]
