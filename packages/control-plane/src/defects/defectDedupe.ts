/**
 * Defect identity + deduplication.
 * Multiple observations of the same underlying bug collapse to one unique defect
 * while preserving observation evidence.
 */

import type { DiscoveredDefect } from "./defectDiscovery"

export type DefectConfidenceClass =
  | "CONFIRMED"
  | "SUSPECTED"
  | "INCONCLUSIVE"
  | "AGENT_FAILURE"
  | "ENVIRONMENT_FAILURE"

export interface DefectObservation {
  id: string
  title: string
  context?: string
  location?: string
  caseKey?: string
  capturedAt?: string
}

export interface UniqueDefect {
  fingerprint: string
  kind: DiscoveredDefect["kind"]
  status: DiscoveredDefect["status"]
  confidenceClass: DefectConfidenceClass
  title: string
  severity: DiscoveredDefect["severity"]
  confidence: number
  description: string
  primary: DiscoveredDefect
  observations: DefectObservation[]
  observationCount: number
}

function normalizeText(value: string | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/case=[a-z0-9_.:-]+/gi, "")
    .replace(/step=\d+/gi, "")
    .replace(/action=[^;]+/gi, "")
    .trim()
}

/** Stable fingerprint for grouping duplicate detections of one underlying defect. */
export function defectFingerprint(defect: DiscoveredDefect): string {
  const kind = defect.kind
  const location = normalizeText(defect.evidence.location).slice(0, 80)
  const target = normalizeText(defect.evidence.targetLabel).slice(0, 60)
  // Prefer invariant-ish title without case keys
  const titleCore = normalizeText(defect.title)
    .replace(/business assertion failed in [a-z0-9_.:-]+:\s*/i, "")
    .replace(/\bin\s+[a-z0-9_.:-]+\b/gi, "")
    .slice(0, 120)
  const descCore = normalizeText(defect.description).slice(0, 100)
  // Arithmetic / calculation defects share one identity per location+kind.
  if (kind === "incorrect_calculation") {
    return `incorrect_calculation|${location || "app"}|${titleCore.slice(0, 40) || descCore.slice(0, 40)}`
  }
  // A collection contradiction is the same finding across the probe, the follow-up, a later
  // window and a resume when the collection, the record and the listing value agree.
  const collection = defect.evidence.context?.match(/collection=([^;]+)/)?.[1]
  const record = defect.evidence.context?.match(/record=([^;]+)/)?.[1]
  const value = defect.evidence.context?.match(/value=([^;]+)/)?.[1]
  if (kind === "cross_view_inconsistency" && collection && record && value) {
    return `cross_view_inconsistency|${normalizeText(collection)}|${normalizeText(record)}|${normalizeText(value)}`
  }
  return [kind, location, target || titleCore.slice(0, 60), descCore.slice(0, 50)].filter(Boolean).join("|")
}

export function confidenceClassOf(defect: DiscoveredDefect): DefectConfidenceClass {
  if (defect.status === "confirmed" && defect.confidence >= 0.75) return "CONFIRMED"
  if (defect.status === "confirmed") return "SUSPECTED"
  if (defect.confidence < 0.4) return "INCONCLUSIVE"
  return "SUSPECTED"
}

function mergeSeverity(
  a: DiscoveredDefect["severity"],
  b: DiscoveredDefect["severity"],
): DiscoveredDefect["severity"] {
  const order = { critical: 4, high: 3, medium: 2, low: 1 } as const
  return order[a] >= order[b] ? a : b
}

function extractCaseKey(context?: string): string | undefined {
  const m = context?.match(/case=([A-Za-z0-9_.:-]+)/)
  return m?.[1]
}

/**
 * Collapse duplicate defect reports. Preserves all observation contexts under each unique defect.
 */
export function dedupeDiscoveredDefects(defects: DiscoveredDefect[]): {
  unique: UniqueDefect[]
  duplicateRate: number
  totalObservations: number
  uniqueCount: number
} {
  const groups = new Map<string, UniqueDefect>()
  for (const defect of defects) {
    const fingerprint = defectFingerprint(defect)
    const existing = groups.get(fingerprint)
    const observation: DefectObservation = {
      id: defect.id,
      title: defect.title,
      context: defect.evidence.context,
      location: defect.evidence.location,
      caseKey: extractCaseKey(defect.evidence.context),
    }
    if (!existing) {
      groups.set(fingerprint, {
        fingerprint,
        kind: defect.kind,
        status: defect.status,
        confidenceClass: confidenceClassOf(defect),
        title: defect.title,
        severity: defect.severity,
        confidence: defect.confidence,
        description: defect.description,
        primary: defect,
        observations: [observation],
        observationCount: 1,
      })
      continue
    }
    existing.observations.push(observation)
    existing.observationCount++
    existing.severity = mergeSeverity(existing.severity, defect.severity)
    existing.confidence = Math.max(existing.confidence, defect.confidence)
    if (defect.status === "confirmed" && existing.status !== "confirmed") {
      existing.status = "confirmed"
      existing.primary = defect
      existing.title = defect.title
      existing.description = defect.description
    }
    existing.confidenceClass = confidenceClassOf(existing.primary)
  }

  const unique = [...groups.values()].sort((a, b) => b.observationCount - a.observationCount)
  const totalObservations = defects.length
  const uniqueCount = unique.length
  const duplicateRate =
    totalObservations === 0 ? 0 : Math.round(((totalObservations - uniqueCount) / totalObservations) * 1000) / 1000

  return { unique, duplicateRate, totalObservations, uniqueCount }
}

/** Flatten unique defects back to DiscoveredDefect[] (one primary per group) for report compatibility. */
export function uniqueDefectsAsDiscovered(unique: UniqueDefect[]): DiscoveredDefect[] {
  return unique.map(u => ({
    ...u.primary,
    title: u.observationCount > 1 ? `${u.title} (${u.observationCount} observations)` : u.title,
    evidence: {
      ...u.primary.evidence,
      context: [
        u.primary.evidence.context,
        u.observationCount > 1 ? `deduped_observations=${u.observationCount}` : "",
        `fingerprint=${u.fingerprint}`,
      ]
        .filter(Boolean)
        .join("; "),
    },
  }))
}
