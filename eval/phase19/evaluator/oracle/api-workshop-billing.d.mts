export type OracleVerdict = "reference" | "deviant" | "other"

export interface ReferenceCheck {
  id: string
  dependsOn: string[]
  ok: boolean
  error?: string
}

export interface BillingReport {
  applicationId: string
  baseUrl: string
  reference: ReferenceCheck[]
  defects: Record<string, { observation: string; verdict: OracleVerdict }>
}

/** Black-box HTTP probes against a running Workshop Billing API. */
export function probeBilling(baseUrl: string): Promise<BillingReport>
