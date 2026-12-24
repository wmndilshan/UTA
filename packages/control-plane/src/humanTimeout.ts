import type { HumanRequest, HumanResponse } from "@uta/core"

/**
 * The safe answer when no human responds — unattended, or the prompt timed out. Every answer
 * refuses or skips: a person's silence must never be read as permission, least of all for a
 * destructive step.
 */
export function safeDefaultAnswer(request: HumanRequest, reason: string): HumanResponse {
  switch (request.kind) {
    case "approval": return { kind: "approval", decision: "reject", note: reason }
    case "humanAction": return { kind: "humanAction", done: false }
    case "guidance": return { kind: "guidance", text: "", skip: true }
    case "reviewCases": return { kind: "reviewCases", approvedKeys: [] }
    case "targetSelection": return { kind: "targetSelection", skip: true }
  }
}
