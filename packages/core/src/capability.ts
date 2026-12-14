import type { ActionType } from "./action"
import type { Platform } from "./platform"

/** Same honesty levels as the iOS agent's capability matrix. */
export type CapabilityStatus =
  | "LIVE_VERIFIED"
  | "IMPLEMENTED"
  | "FAIL_CLOSED"
  | "NOT_SUPPORTED"

export interface CapabilityMatrix {
  platform: Platform
  driver: string
  actions: Record<ActionType, CapabilityStatus>
  observe: CapabilityStatus
  screenshot: CapabilityStatus
  logs: CapabilityStatus
}

export function isUsable(status: CapabilityStatus): boolean {
  return status === "LIVE_VERIFIED" || status === "IMPLEMENTED"
}

export class UnsupportedCapabilityError extends Error {
  constructor(readonly platform: Platform, readonly capability: string, readonly status: CapabilityStatus) {
    super(`${capability} is ${status} on ${platform}`)
    this.name = "UnsupportedCapabilityError"
  }
}
