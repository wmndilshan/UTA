/** Evaluator-only labels for the ticket-desk holdout. Production code must not import this file. */
export const TICKET_DESK_LABELS = {
  healthy: { defects: [] as string[] },
  defective: { defects: ["T-118"] },
} as const
