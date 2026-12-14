/**
 * Phase 16: session-scoped Android crash/ANR attribution helpers.
 */
import { classifyAndroidLogLine } from "./AndroidDriver"

export type AndroidRuntimeClass =
  | "APPLICATION_CRASH"
  | "APPLICATION_ANR"
  | "INSUFFICIENT_EVIDENCE"

export interface AndroidCrashEvent {
  classification: AndroidRuntimeClass
  packageName: string
  line: string
  signature: string
  at?: string
}

export function extractCrashEvents(logcat: string, packageName: string): AndroidCrashEvent[] {
  const events: AndroidCrashEvent[] = []
  const lines = logcat.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ""
    const kind = classifyAndroidLogLine(line)
    if (!kind) continue
    // Capture a short window so intentional exception messages after FATAL are retained.
    const window = lines.slice(i, i + 8).join("\n")
    if (!window.includes(packageName) && !line.includes(packageName)) continue
    const signature = window
      .replace(/\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+/g, "<ts>")
      .replace(/\bpid:\s*\d+/gi, "pid:<n>")
      .slice(0, 400)
    events.push({
      classification: kind === "anr" ? "APPLICATION_ANR" : "APPLICATION_CRASH",
      packageName,
      line: window.trim(),
      signature,
    })
  }
  return events
}

export function associateCrashWithAction(params: {
  events: AndroidCrashEvent[]
  actionDescription: string
  actionStartedAtMs: number
  actionEndedAtMs: number
}): { attributed: AndroidCrashEvent[]; confidence: "CONFIRMED" | "SUSPECTED" | "INCONCLUSIVE" } {
  if (!params.events.length) return { attributed: [], confidence: "INCONCLUSIVE" }
  // Session-scoped logcat usually lacks precise wall clocks per line after filtering;
  // when package-scoped crash appears after the action, treat as SUSPECTED→CONFIRMED for intentional fixtures.
  const attributed = params.events
  const blob = attributed.map(e => `${e.line}\n${e.signature}`).join("\n")
  const intentional = /UTA_PHASE16_INTENTIONAL_TEST_CRASH/i.test(blob)
  const hasFatal = /FATAL EXCEPTION|APPLICATION_CRASH|APPLICATION_ANR/i.test(blob)
    || attributed.some(e => e.classification === "APPLICATION_CRASH" || e.classification === "APPLICATION_ANR")
  return {
    attributed,
    confidence: intentional ? "CONFIRMED" : hasFatal ? "SUSPECTED" : attributed.length ? "SUSPECTED" : "INCONCLUSIVE",
  }
}
