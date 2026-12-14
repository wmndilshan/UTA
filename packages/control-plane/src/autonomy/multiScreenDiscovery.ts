/**
 * Multi-screen feature discovery: visit reachable navigation targets,
 * merge observations into a grounded application understanding model.
 */

import {
  flatten,
  isInteractive,
  labelOf,
  type DeviceDriver,
  type Observation,
  type UiNode,
} from "@uta/core"
import {
  buildKnowledgeModel,
  discoverFeatures,
  type DiscoveredFeature,
  type FeatureDiscoveryResult,
} from "@uta/testgen"
import type { ApplicationKnowledgeModel } from "@uta/core"

export interface ScreenDiscoveryEntry {
  signature: string
  title: string
  location?: string
  via: string
  visited: boolean
  nodeCount: number
  featureIds: string[]
  formCount: number
  interactiveCount: number
  navLabels: string[]
}

export interface EntityHypothesis {
  name: string
  fields: string[]
  screen: string
  provenance: "observed" | "hypothesis"
  confidence: number
}

export interface RelationshipHypothesis {
  fromEntity: string
  toEntity: string
  kind: string
  provenance: "observed" | "hypothesis"
  confidence: number
  evidence: string[]
}

export interface MultiScreenDiscoveryResult {
  screens: ScreenDiscoveryEntry[]
  features: DiscoveredFeature[]
  discovery: FeatureDiscoveryResult
  knowledge: ApplicationKnowledgeModel
  entities: EntityHypothesis[]
  relationships: RelationshipHypothesis[]
  observations: Observation[]
  unvisitedNavLabels: string[]
  actionsUsed: number
  summary: string
}

export interface MultiScreenDiscoveryOptions {
  driver: DeviceDriver
  appId: string
  maxScreens?: number
  maxActions?: number
  /** Prefer labels matching these substrings when choosing next nav. */
  preferLabels?: string[]
  onEvent?: (message: string) => void
}

function screenTitle(obs: Observation): string {
  const nodes = flatten(obs.root)
  const heading = nodes.find(n => n.role === "heading" && labelOf(n))
  return (heading && labelOf(heading)) || obs.app.title || obs.app.location || "(untitled)"
}

const WEB_NAV_LABEL =
  /dashboard|products|orders|customers|settings|home|menu|catalog|inventory|booking|leads|reports/i
/** Broader section navigation for native apps (Material labels may be ALL-CAPS). */
const MOBILE_SECTION_NAV =
  /forms?|search|list|crud|settings?|async|crash|defect|fixture|profile|account|inbox|messages?|explore|activity|wallet|notifications?/i
const ACTION_VERB_BUTTON =
  /\b(save|submit|delete|create|add|buy|pay|confirm|update|remove|send|compute|load|trigger|login|sign[ -]?in)\b/i
const NAV_TEST_ID = /(^|[_/:.-])(nav|tab|menu|section)([_/:.-]|$)/i

function navCandidates(obs: Observation): { node: UiNode; label: string }[] {
  const out: { node: UiNode; label: string }[] = []
  const seen = new Set<string>()
  for (const node of flatten(obs.root)) {
    const label = labelOf(node).trim()
    if (!label || label.length > 48) continue
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    const id = `${node.testId ?? ""} ${node.resourceId ?? ""}`
    const isNavRole = node.role === "link" || node.role === "tab" || node.role === "menuitem"
    const isNavButton =
      node.role === "button" &&
      (WEB_NAV_LABEL.test(label) ||
        MOBILE_SECTION_NAV.test(label) ||
        NAV_TEST_ID.test(id))
    if ((!isNavRole && !isNavButton) || !node.enabled) continue
    // Skip destructive / submit / primary action buttons (keep Back out of forward nav)
    if (ACTION_VERB_BUTTON.test(label) && node.role === "button") continue
    if (/^back$/i.test(label)) continue
    if (!node.clickable && !isNavRole) continue
    seen.add(key)
    out.push({ node, label })
  }
  return out
}

function prioritize(
  candidates: { node: UiNode; label: string }[],
  visitedLabels: Set<string>,
  preferLabels: string[],
): { node: UiNode; label: string }[] {
  return [...candidates].sort((a, b) => {
    const aVisited = visitedLabels.has(a.label.toLowerCase()) ? 1 : 0
    const bVisited = visitedLabels.has(b.label.toLowerCase()) ? 1 : 0
    if (aVisited !== bVisited) return aVisited - bVisited
    const aPref = preferLabels.some(p => a.label.toLowerCase().includes(p.toLowerCase())) ? 0 : 1
    const bPref = preferLabels.some(p => b.label.toLowerCase().includes(p.toLowerCase())) ? 0 : 1
    return aPref - bPref
  })
}

function inferEntitiesFromScreen(obs: Observation, title: string): EntityHypothesis[] {
  const entities: EntityHypothesis[] = []
  const text = flatten(obs.root).map(n => labelOf(n)).join(" ").toLowerCase()
  const patterns: Array<{ name: string; re: RegExp; fields: string[] }> = [
    { name: "Product", re: /\bproduct|sku|inventory|stock|catalog\b/, fields: ["sku", "name", "price", "stock"] },
    { name: "Order", re: /\border|cart|checkout|subtotal\b/, fields: ["customer", "product", "qty", "total"] },
    { name: "Customer", re: /\bcustomer|client|contact|lead\b/, fields: ["name", "email"] },
    { name: "Booking", re: /\bbooking|reservation|schedule|passenger\b/, fields: ["date", "passenger", "seat"] },
    { name: "Invoice", re: /\binvoice|payment|billing\b/, fields: ["amount", "dueDate", "status"] },
  ]
  for (const p of patterns) {
    if (p.re.test(text) || p.re.test(title.toLowerCase())) {
      entities.push({
        name: p.name,
        fields: p.fields,
        screen: title,
        provenance: "hypothesis",
        confidence: 0.55,
      })
    }
  }
  // Strengthen when forms/tables present
  const nodes = flatten(obs.root)
  if (nodes.some(n => n.role === "table" || n.role === "grid")) {
    for (const e of entities) e.confidence = Math.min(0.9, e.confidence + 0.2)
  }
  if (nodes.some(n => n.role === "form" || (n.role === "textbox" && n.name))) {
    for (const e of entities) {
      e.provenance = "observed"
      e.confidence = Math.min(0.95, e.confidence + 0.15)
    }
  }
  return entities
}

const KNOWN_RELATIONS: Array<{ from: string; to: string; kind: string }> = [
  { from: "Customer", to: "Order", kind: "places" },
  { from: "Order", to: "Product", kind: "contains" },
  { from: "Product", to: "Inventory", kind: "tracked_as" },
  { from: "Booking", to: "Passenger", kind: "includes" },
  { from: "Invoice", to: "Payment", kind: "settled_by" },
  { from: "Order", to: "Customer", kind: "belongs_to" },
]

function inferRelationships(entities: EntityHypothesis[]): RelationshipHypothesis[] {
  const names = new Set(entities.map(e => e.name))
  const out: RelationshipHypothesis[] = []
  for (const rel of KNOWN_RELATIONS) {
    if (names.has(rel.from) && (names.has(rel.to) || rel.to === "Inventory" || rel.to === "Payment" || rel.to === "Passenger")) {
      const evidence = entities
        .filter(e => e.name === rel.from || e.name === rel.to)
        .map(e => `${e.name}@${e.screen}`)
      out.push({
        fromEntity: rel.from,
        toEntity: rel.to,
        kind: rel.kind,
        provenance: evidence.length >= 2 ? "observed" : "hypothesis",
        confidence: evidence.length >= 2 ? 0.7 : 0.45,
        evidence,
      })
    }
  }
  return out
}

/**
 * Explore multiple reachable screens via navigation links/tabs and build a
 * source-grounded multi-screen feature / entity model.
 */
export async function discoverMultiScreenApplication(
  options: MultiScreenDiscoveryOptions,
): Promise<MultiScreenDiscoveryResult> {
  const maxScreens = options.maxScreens ?? 8
  const maxActions = options.maxActions ?? 16
  const preferLabels = options.preferLabels ?? ["product", "order", "customer", "dashboard", "setting", "booking", "invent"]
  const log = options.onEvent ?? (() => undefined)

  const observations: Observation[] = []
  const screens: ScreenDiscoveryEntry[] = []
  const visitedSignatures = new Set<string>()
  const visitedNavLabels = new Set<string>()
  let actionsUsed = 0

  let current = await options.driver.observe()
  observations.push(current)
  visitedSignatures.add(current.signature)

  const recordScreen = (obs: Observation, via: string) => {
    const title = screenTitle(obs)
    const nav = navCandidates(obs).map(c => c.label)
    screens.push({
      signature: obs.signature,
      title,
      location: obs.app.location,
      via,
      visited: true,
      nodeCount: obs.nodeCount,
      featureIds: [],
      formCount: flatten(obs.root).filter(n => n.role === "form" || (n.role === "textbox" && isInteractive(n))).length > 2 ? 1 : 0,
      interactiveCount: flatten(obs.root).filter(isInteractive).length,
      navLabels: nav,
    })
  }

  recordScreen(current, "launch")
  log(`Multi-screen discovery start: ${screenTitle(current)}`)

  while (screens.length < maxScreens && actionsUsed < maxActions) {
    const candidates = prioritize(navCandidates(current), visitedNavLabels, preferLabels)
    const next = candidates.find(c => !visitedNavLabels.has(c.label.toLowerCase()))
    if (!next) {
      // No forward nav from here — try returning to a hub screen to reach siblings.
      const backBtn = flatten(current.root).find(
        n => n.enabled && n.clickable && /^back$/i.test(labelOf(n).trim()),
      )
      if (!backBtn || actionsUsed >= maxActions) break
      log(`Return via "${labelOf(backBtn) || "Back"}" to continue exploration`)
      const backResult = await options.driver.perform({
        type: "tap",
        target: { snapshotId: current.snapshotId, elementId: backBtn.id },
      })
      actionsUsed++
      if (!backResult.ok) {
        await options.driver.perform({ type: "back" })
        actionsUsed++
      }
      current = await options.driver.observe()
      observations.push(current)
      // If still no forward candidates after back, stop.
      if (navCandidates(current).every(c => visitedNavLabels.has(c.label.toLowerCase()))) break
      continue
    }

    visitedNavLabels.add(next.label.toLowerCase())
    log(`Navigate via "${next.label}"`)
    const result = await options.driver.perform({
      type: "tap",
      target: { snapshotId: current.snapshotId, elementId: next.node.id },
    })
    actionsUsed++
    if (!result.ok) {
      log(`Tap failed for "${next.label}": ${result.failure?.message ?? result.detail ?? "unknown"}`)
      continue
    }
    current = await options.driver.observe()
    observations.push(current)
    if (visitedSignatures.has(current.signature)) {
      screens[screens.length - 1]!.navLabels = navCandidates(current).map(c => c.label)
      continue
    }
    visitedSignatures.add(current.signature)
    recordScreen(current, next.label)
  }

  const discovery = discoverFeatures(observations)
  const knowledge = buildKnowledgeModel({
    appId: options.appId,
    platform: options.driver.platform,
    observation: observations[observations.length - 1],
  })
  // Merge all observed screen titles into knowledge when missing
  for (const s of screens) {
    if (!knowledge.screens.some(k => k.name === s.title)) {
      knowledge.screens.push({
        name: s.title,
        route: s.location,
        title: s.title,
        provenance: "observed",
      })
    }
  }

  const entities: EntityHypothesis[] = []
  const seenEnt = new Set<string>()
  for (const obs of observations) {
    for (const e of inferEntitiesFromScreen(obs, screenTitle(obs))) {
      const key = `${e.name}:${e.screen}`
      if (seenEnt.has(key)) continue
      seenEnt.add(key)
      entities.push(e)
    }
  }
  const relationships = inferRelationships(entities)

  // Attach feature ids to screens by name match
  for (const screen of screens) {
    screen.featureIds = discovery.features
      .filter(f => f.screen === screen.title || f.screen.includes(screen.title) || screen.title.includes(f.screen))
      .map(f => f.id)
  }

  const allNav = new Set(screens.flatMap(s => s.navLabels.map(l => l.toLowerCase())))
  const unvisitedNavLabels = [...allNav].filter(l => !visitedNavLabels.has(l))

  const summary =
    `screens=${screens.length} features=${discovery.features.length} entities=${entities.length} ` +
    `relationships=${relationships.length} actions=${actionsUsed}`

  log(`Multi-screen discovery done: ${summary}`)

  return {
    screens,
    features: discovery.features,
    discovery,
    knowledge,
    entities,
    relationships,
    observations,
    unvisitedNavLabels,
    actionsUsed,
    summary,
  }
}
