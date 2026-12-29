/**
 * Durable autonomous-session checkpoints for resume after budget exhaustion / interruption.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { TestCase } from "@uta/core"
import type { Subgoal } from "./goals"
import type { ScheduledCaseStatus } from "./testScheduler"

export const AUTONOMOUS_CHECKPOINT_VERSION = 1 as const

export interface AutonomousCaseProgress {
  key: string
  status: ScheduledCaseStatus
  skipReason?: string
  summary?: string
}

export interface AutonomousSessionCheckpoint {
  version: typeof AUTONOMOUS_CHECKPOINT_VERSION
  sessionId: string
  appId: string
  platform: string
  objective: string
  targetIdentity: {
    packageName?: string
    baseUrl?: string
    serial?: string
    screenBridgeUrl?: string
  }
  startedAt: string
  updatedAt: string
  subgoals: Subgoal[]
  completedCaseKeys: string[]
  pendingCaseKeys: string[]
  caseProgress: AutonomousCaseProgress[]
  /** Serialized admitted cases still pending (small YAML-ready IR). */
  pendingCases: TestCase[]
  budget: {
    maxRuntimeMs: number
    maxActions: number
    maxTestCases: number
    actionsUsed: number
    elapsedMs: number
  }
  defectFingerprints: string[]
  /** Records whose detail a session verified. A resume keeps them verified and does not repeat them. */
  collectionRecords?: Array<{ collectionKey: string; recordKey: string; title: string; fieldsAsserted?: number }>
  /** Admitted collection findings, kept so a resume does not count the same contradiction twice. */
  collectionFindings?: Array<{
    id: string
    kind: string
    status: "confirmed" | "suspected"
    title: string
    severity: "critical" | "high" | "medium" | "low"
    confidence: number
    description: string
    evidence: { action?: string; location?: string; context?: string; targetLabel?: string }
  }>
  stoppingReason?: string
}

export function checkpointPathFor(artifactDir: string): string {
  return join(artifactDir, "autonomous-checkpoint.json")
}

export function saveAutonomousCheckpoint(path: string, checkpoint: AutonomousSessionCheckpoint): void {
  mkdirSync(dirname(path), { recursive: true })
  const payload: AutonomousSessionCheckpoint = {
    ...checkpoint,
    version: AUTONOMOUS_CHECKPOINT_VERSION,
    updatedAt: new Date().toISOString(),
  }
  writeFileSync(path, JSON.stringify(payload, null, 2) + "\n")
}

export function loadAutonomousCheckpoint(path: string): AutonomousSessionCheckpoint | null {
  if (!existsSync(path)) return null
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as AutonomousSessionCheckpoint
    if (raw.version !== AUTONOMOUS_CHECKPOINT_VERSION) return null
    if (!raw.sessionId || !raw.appId) return null
    return raw
  } catch {
    return null
  }
}

export function targetMatchesCheckpoint(
  checkpoint: AutonomousSessionCheckpoint,
  identity: AutonomousSessionCheckpoint["targetIdentity"],
): { ok: boolean; reason?: string } {
  if (checkpoint.appId && identity.packageName && checkpoint.appId !== identity.packageName && checkpoint.targetIdentity.packageName) {
    if (checkpoint.targetIdentity.packageName !== identity.packageName) {
      return { ok: false, reason: `package mismatch: checkpoint=${checkpoint.targetIdentity.packageName} current=${identity.packageName}` }
    }
  }
  if (checkpoint.targetIdentity.baseUrl && identity.baseUrl && checkpoint.targetIdentity.baseUrl !== identity.baseUrl) {
    return { ok: false, reason: `baseUrl mismatch: checkpoint=${checkpoint.targetIdentity.baseUrl} current=${identity.baseUrl}` }
  }
  if (checkpoint.targetIdentity.serial && identity.serial && checkpoint.targetIdentity.serial !== identity.serial) {
    // Allow USB↔Wi-Fi serial change when both refer to connected transport of same session.
    const usbToWifi =
      !checkpoint.targetIdentity.serial.includes(":") && identity.serial.includes(":")
    const wifiToUsb =
      checkpoint.targetIdentity.serial.includes(":") && !identity.serial.includes(":")
    if (!usbToWifi && !wifiToUsb) {
      return { ok: false, reason: `serial mismatch: checkpoint=${checkpoint.targetIdentity.serial} current=${identity.serial}` }
    }
  }
  return { ok: true }
}

/** Filter admitted cases so completed state-changing work is not repeated. */
export function pendingCasesFromCheckpoint(
  checkpoint: AutonomousSessionCheckpoint,
  admitted: TestCase[],
): { pending: TestCase[]; alreadyCompleted: string[] } {
  const done = new Set(checkpoint.completedCaseKeys)
  const pending = admitted.filter(tc => !done.has(tc.key))
  return { pending, alreadyCompleted: [...done] }
}
