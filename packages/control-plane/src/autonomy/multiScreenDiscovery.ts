/**
 * Multi-screen feature discovery: visit reachable navigation targets,
 * merge observations into a grounded application understanding model.
 */

import {
  discoverCollections,
  flatten,
  isInteractive,
  isLoadingScreen,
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
import type { NavHop, ScreenVisit } from "./collectionInventory"
import { stableQuery } from "../planning/planner"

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
  /** Every observation with the navigation that reached it and the scrolls that revealed its lists. */
  visits: ScreenVisit[]
  unvisitedNavLabels: string[]
  actionsUsed: number
  summary: string
}

export interface MultiScreenDiscoveryOptions {
  driver: DeviceDriver
  appId: string
  maxScreens?: number
  maxActions?: number
  /** Stop visiting new screens after this long; what was seen so far is still used. */
  maxMs?: number
  /** Prefer labels matching these substrings when choosing next nav. */
  preferLabels?: string[]
  onEvent?: (message: string) => void
  /** Scroll a screen with no collection but a scrollable list, in case it renders a window at a time. */
  revealLazyLists?: boolean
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
/** Controls that open a menu or share sheet rather than a screen: tapping them does nothing to navigate. */
const OVERFLOW_CONTROL = /^(more options|more|overflow|open menu|close menu|close|dismiss|share)$/i

/**
 * Buttons that are a way around rather than an action, whatever language they are in: a run of
 * same-kind controls side by side in which one marks itself selected (a tab bar), or a lone
 * control that carries a selected state. A row of action buttons selects nothing, so it is left alone.
 */
function structuralNavIds(obs: Observation): Set<string> {
  const ids = new Set<string>()
  for (const parent of flatten(obs.root)) {
    let run: UiNode[] = []
    const flush = (): void => {
      // Side by side: the centres line up vertically while they differ horizontally.
      const sideBySide = run.length >= 3 && run.some(node => node.selected !== undefined) && run.every(node => node.bounds) && run.slice(1).every((node, i) => {
        const a = run[i]!.bounds!
        const b = node.bounds!
        return Math.abs(b.y + b.height / 2 - (a.y + a.height / 2)) <= a.height * 0.5 && Math.abs(b.x - a.x) >= a.width * 0.5
      })
      if (sideBySide) for (const node of run) ids.add(node.id)
      run = []
    }
    for (const child of parent.children) {
      if ((child.role === "button" || child.role === "link") && child.enabled && child.clickable !== false) {
        if (run.length && run[0]!.role !== child.role) flush()
        run.push(child)
      } else flush()
    }
    flush()
  }
  for (const node of flatten(obs.root)) if (node.selected !== undefined && (node.role === "button" || node.role === "link")) ids.add(node.id)
  return ids
}

/** Everything inside the records of the screen's collections: opened by verified cases, not by discovery. */
function recordPartIds(obs: Observation): Set<string> {
  const byId = new Map(flatten(obs.root).map(node => [node.id, node]))
  const ids = new Set<string>()
  const take = (node: UiNode): void => {
    ids.add(node.id)
    for (const child of node.children) take(child)
  }
  for (const collection of discoverCollections(obs.root)) {
    for (const record of collection.records) {
      const node = byId.get(record.nodeId)
      if (node) take(node)
    }
  }
  return ids
}

function navCandidates(obs: Observation): { node: UiNode; label: string }[] {
  const out: { node: UiNode; label: string }[] = []
  const seen = new Set<string>()
  const structural = structuralNavIds(obs)
  // A record's own link opens the record; it is not a way to another screen. Opening records is
  // what the collection cases do, with verification — discovery would only spend its budget there.
  const records = recordPartIds(obs)
  for (const node of flatten(obs.root)) {
    if (records.has(node.id)) continue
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
        NAV_TEST_ID.test(id) ||
        structural.has(node.id))
    if ((!isNavRole && !isNavButton) || !node.enabled) continue
    // Skip destructive / submit / primary action buttons (keep Back out of forward nav)
    if (ACTION_VERB_BUTTON.test(label) && node.role === "button") continue
    if (/^back$/i.test(label)) continue
    if (OVERFLOW_CONTROL.test(label)) continue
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
 * Some lists render only the window in view (Flutter ListView) and show no records until the
 * first scroll. Bounded: a couple of scrolls, stopped as soon as a collection appears or the
 * screen stops changing. Each observation is kept with the scroll count that produced it.
 */async function revealLazyList(driver: DeviceDriver, observation: Observation, log: (message: string) => void): Promise<Array<{ observation: Observation; scrolls: number }>> {
  if (discoverCollections(observation.root).length > 0 || !flatten(observation.root).some(node => node.role === "scrollview")) return []
  const revealed: Array<{ observation: Observation; scrolls: number }> = []
  let current = observation
  for (let scrolls = 1; scrolls <= 2; scrolls++) {
    const scrolled = await driver.perform({ type: "scroll", direction: "down", amount: 0.8 })
    if (!scrolled.ok) break
    await driver.perform({ type: "wait", ms: 900 })
    current = await driver.observe()
    revealed.push({ observation: current, scrolls })
    const collections = discoverCollections(current.root)
    if (collections.length > 0) {
      log(`scroll ${scrolls} revealed a ${collections[0]!.kind} with ${collections[0]!.records.length} record(s)`)
      break
    }
    if (current.signature === observation.signature && scrolls >= 2) break
  }
  return revealed
}

const pause = (ms: number): Promise<void> => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Observes a screen, waiting briefly while it shows a loading message instead of its content.
 * A page that fetches its rows after navigation would otherwise be read as showing a single
 * record named "Loading …". Bounded, so a screen that never finishes does not stall discovery.
 */
async function settledObservation(
  driver: DeviceDriver,
  observation: Observation,
  options: { tries?: number; delayMs?: number } = {},
): Promise<Observation> {
  let current = observation
  for (let i = 0; i < (options.tries ?? 6) && !current.app.blocker && isLoadingScreen(current.root); i++) {
    await pause(options.delayMs ?? 400)
    current = await driver.observe()
  }
  // A listing can paint its chrome before its rows arrive, without a "Loading" message. If no
  // collection is visible yet, wait briefly for the rows rather than recording an empty screen.
  if (!current.app.blocker && discoverCollections(current.root).length === 0) {
    // Time-based: on a phone one observation already takes longer than this whole wait.
    const giveUpAt = Date.now() + 4 * (options.delayMs ?? 400)
    for (let i = 0; i < 4 && (i === 0 || Date.now() < giveUpAt); i++) {
      await pause(options.delayMs ?? 400)
      current = await driver.observe()
      if (discoverCollections(current.root).length > 0 || isLoadingScreen(current.root)) break
    }
    for (let i = 0; i < (options.tries ?? 6) && !current.app.blocker && isLoadingScreen(current.root); i++) {
      await pause(options.delayMs ?? 400)
      current = await driver.observe()
    }
  }
  return current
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
  const visits: ScreenVisit[] = []
  const screens: ScreenDiscoveryEntry[] = []
  const visitedSignatures = new Set<string>()
  const visitedNavLabels = new Set<string>()
  // The taps that led from the start to the screen being observed, and the route each known
  // screen was first reached by: a tap that lands on a known screen restores that route.
  let trail: NavHop[] = []
  const routeOf = new Map<string, NavHop[]>()
  let actionsUsed = 0
  const visit = (observation: Observation, scrolls = 0): void => {
    observations.push(observation)
    visits.push({ observation, path: [...trail], scrolls })
    if (!routeOf.has(observation.signature)) routeOf.set(observation.signature, [...trail])
  }
  /**
   * Scrolls a lazy list into view. Returns the latest observation: scrolling replaces the
   * snapshot, so the screen as last seen is what subsequent taps must be resolved against.
   */
  const reveal = async (observation: Observation): Promise<Observation> => {
    if (options.revealLazyLists === false) return observation
    let latest = observation
    for (const step of await revealLazyList(options.driver, observation, log)) {
      visit(step.observation, step.scrolls)
      latest = step.observation
    }
    return latest
  }

  const deadline = Date.now() + (options.maxMs ?? Infinity)
  let current = await settledObservation(options.driver, await options.driver.observe())
  visit(current)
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
  current = await reveal(current)

  while (screens.length < maxScreens && actionsUsed < maxActions) {
    if (Date.now() >= deadline) {
      log(`Exploration time used after ${screens.length} screen(s); testing what was found`)
      break
    }
    const candidates = prioritize(navCandidates(current), visitedNavLabels, preferLabels)
    const next = candidates.find(c => !visitedNavLabels.has(c.label.toLowerCase()))
    if (!next) {
      // No forward nav from here — go back the way we came, then look for siblings.
      const backBtn = flatten(current.root).find(
        n => n.enabled && n.clickable && /^back$/i.test(labelOf(n).trim()),
      )
      if (actionsUsed >= maxActions) break
      if (backBtn) {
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
      } else if (trail.length > 0) {
        log("Return with Back to continue exploration")
        await options.driver.perform({ type: "back" })
        actionsUsed++
      } else break
      current = await settledObservation(options.driver, await options.driver.observe())
      trail = routeOf.get(current.signature) ?? trail.slice(0, -1)
      visit(current)
      // If still no forward candidates after back, stop.
      if (navCandidates(current).every(c => visitedNavLabels.has(c.label.toLowerCase()))) break
      continue
    }

    visitedNavLabels.add(next.label.toLowerCase())
    log(`Navigate via "${next.label}"`)
    const hop: NavHop = { label: next.label, query: stableQuery(next.node) ?? { role: next.node.role, text: next.label }, screen: current }
    const result = await options.driver.perform({
      type: "tap",
      target: { snapshotId: current.snapshotId, elementId: next.node.id },
    })
    actionsUsed++
    if (!result.ok) {
      log(`Tap failed for "${next.label}": ${result.failure?.message ?? result.detail ?? "unknown"}`)
      continue
    }
    current = await settledObservation(options.driver, await options.driver.observe())
    if (!current.app.foreground && !current.app.blocker) {
      // The control left the application (another app, an interstitial): come straight back.
      log(`"${next.label}" left the application (${current.app.location ?? "another app"}); returning`)
      await options.driver.perform({ type: "back" })
      actionsUsed++
      current = await settledObservation(options.driver, await options.driver.observe())
      visit(current)
      continue
    }
    if (visitedSignatures.has(current.signature)) {
      // Back on a screen already seen: the route there is the one it was first reached by.
      trail = current.signature === visits[0]!.observation.signature ? [] : [...(routeOf.get(current.signature) ?? trail)]
      visit(current)
      screens[screens.length - 1]!.navLabels = navCandidates(current).map(c => c.label)
      continue
    }
    visitedSignatures.add(current.signature)
    // The screen is reached by this tap: its route includes it.
    trail = [...trail, hop]
    visit(current)
    recordScreen(current, next.label)
    current = await reveal(current)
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
    visits,
    unvisitedNavLabels,
    actionsUsed,
    summary,
  }
}
