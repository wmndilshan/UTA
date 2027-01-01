/**
 * Bounded enumeration of a collection that renders only a window, pages with Load more, or
 * recycles its nodes. Distinct records are kept by the identity the observation gave them;
 * a second sighting of the same key is not a new record.
 */

import {
  collectionScrollHost,
  discoverCollections,
  flatten,
  matchRecord,
  resolveQuery,
  scrollHostQuery,
  textKey,
  type CollectionRecord,
  type DeviceDriver,
  type ElementQuery,
  type Observation,
  type UiCollection,
} from "@uta/core"
import type { CollectionSite } from "./collectionInventory"

export type EnumerationStatus =
  | "ENUMERATION_COMPLETE"
  | "ENUMERATION_PARTIAL"
  | "WINDOW_ONLY"
  | "END_NOT_OBSERVED"
  | "BUDGET_EXHAUSTED"

export interface EnumerationResult {
  records: CollectionRecord[]
  status: EnumerationStatus
  windows: number
  scrolls: number
  loadMore: number
  duplicateSightings: number
  evidence: string[]
  /** Each rendered window, in traversal order, so a later case can ground on the window that showed the record. */
  observations: Observation[]
}

export interface EnumerationBudgets {
  maxSteps?: number
  maxRecords?: number
  maxMs?: number
  maxActions?: number
}

const identityOf = (record: CollectionRecord): string => `${record.recordKey}|${textKey(record.title)}`

function collectionOn(observation: Observation, known: UiCollection): UiCollection | undefined {
  const collections = discoverCollections(observation.root)
  const byLabel = collections.find(
    collection => collection.kind === known.kind && textKey(collection.label) === textKey(known.label),
  )
  if (byLabel) return byLabel
  const overlapping = collections.find(collection =>
    collection.records.some(record => known.records.some(seen => identityOf(seen) === identityOf(record))),
  )
  return overlapping ?? collections.find(collection => collection.kind === known.kind)
}

async function tapQuery(driver: DeviceDriver, query: ElementQuery): Promise<boolean> {
  const observation = await driver.observe()
  const resolved = resolveQuery(observation.root, query)
  if (!resolved.ok) return false
  const tapped = await driver.perform({ type: "tap", target: { snapshotId: observation.snapshotId, elementId: resolved.node.id } })
  return tapped.ok
}

async function openSite(driver: DeviceDriver, site: CollectionSite): Promise<Observation> {
  await driver.perform({ type: "launchApp", reset: false })
  for (const step of site.openSteps) {
    if (step.do?.type !== "tap") continue
    await tapQuery(driver, step.do.target)
    await driver.perform({ type: "wait", ms: 250 })
  }
  return driver.observe()
}

function containerQuery(observation: Observation, collection: UiCollection): ElementQuery | undefined {
  const current = collectionOn(observation, collection) ?? collection
  const host = collectionScrollHost(observation.root, current)
  if (host) return scrollHostQuery(host, observation.root)
  if (current.label) return { role: current.containerRole, name: current.label }
  if (current.containerRole) return { role: current.containerRole }
  return undefined
}

function loadMoreQuery(observation: Observation): ElementQuery | undefined {
  const control = flatten(observation.root).find(
    node => (node.role === "button" || node.role === "link") && /load\s*more|show\s*more|see\s*more|view\s*more/i.test(node.name ?? node.text ?? ""),
  )
  if (!control) return undefined
  return control.name ? { role: control.role, name: control.name } : { role: control.role }
}

export function shouldEnumerate(site: CollectionSite): boolean {
  const collection = site.collection
  return collection.virtualized || collection.pagination.kind !== "none"
}

/**
 * The same list reached another way (a Home tab that leads back to the start screen). Testing it
 * again would spend the budget twice and count one record as two.
 */
export function repeatsCollection(site: CollectionSite, earlier: CollectionSite[]): boolean {
  const records = site.collection.records
  return records.length > 0 && earlier.some(other => {
    if (other.collection.kind !== site.collection.kind) return false
    if (other.visit.observation.app.location !== site.visit.observation.app.location) return false
    const known = new Set(other.collection.records.map(identityOf))
    return records.every(record => known.has(identityOf(record)))
  })
}

/**
 * Walk a collection window by window. Stops when no new identity appears, a bound is reached,
 * or the remaining action budget cannot pay for another step. Never claims the end of a list
 * unless a scroll or a Load more produced no new record.
 */
export async function enumerateCollection(
  driver: DeviceDriver,
  site: CollectionSite,
  budgets: EnumerationBudgets = {},
): Promise<EnumerationResult> {
  const maxSteps = budgets.maxSteps ?? 16
  const maxRecords = budgets.maxRecords ?? 80
  const deadline = Date.now() + (budgets.maxMs ?? 45_000)
  const maxActions = budgets.maxActions ?? 40
  const seen = new Map<string, CollectionRecord>()
  let duplicateSightings = 0
  let windows = 0
  let scrolls = 0
  let loadMore = 0
  let actions = 0
  const evidence: string[] = []
  const observations: Observation[] = []

  const remember = (records: CollectionRecord[]): number => {
    let added = 0
    for (const record of records) {
      const key = identityOf(record)
      if (seen.has(key)) {
        duplicateSightings++
        continue
      }
      if (seen.size >= maxRecords) break
      seen.set(key, record)
      added++
    }
    return added
  }

  let observation = await openSite(driver, site)
  actions += 1 + site.openSteps.length
  let current = collectionOn(observation, site.collection) ?? site.collection
  remember(current.records)
  windows++
  observations.push(observation)
  evidence.push(`window 1: ${current.records.length} record(s) on screen, ${seen.size} distinct`)

  let idle = 0
  for (let step = 0; step < maxSteps; step++) {
    if (Date.now() >= deadline || actions >= maxActions || seen.size >= maxRecords) {
      await restoreStart(driver, site, scrolls)
      return {
        records: [...seen.values()],
        status: "BUDGET_EXHAUSTED",
        windows,
        scrolls,
        loadMore,
        duplicateSightings,
        evidence: [...evidence, "enumeration stopped: budget exhausted"],
        observations,
      }
    }
    const more = current.pagination.kind === "load_more" || current.pagination.kind === "next_page" ? loadMoreQuery(observation) : undefined
    if (more) {
      const tapped = await tapQuery(driver, more)
      actions++
      loadMore++
      if (!tapped) break
      await driver.perform({ type: "wait", ms: 300 })
      actions++
    } else {
      const scope = containerQuery(observation, current)
      const resolved = scope ? resolveQuery(observation.root, scope) : undefined
      const scrolled = await driver.perform({
        type: "scroll",
        direction: "down",
        amount: 0.7,
        ...(resolved?.ok ? { target: { snapshotId: observation.snapshotId, elementId: resolved.node.id } } : {}),
      })
      actions++
      scrolls++
      if (!scrolled.ok) break
      await driver.perform({ type: "wait", ms: 300 })
      actions++
    }
    observation = await driver.observe()
    current = collectionOn(observation, site.collection) ?? current
    const added = remember(current.records)
    windows++
    observations.push(observation)
    evidence.push(`window ${windows}: ${current.records.length} on screen, ${added} new, ${seen.size} distinct`)
    if (added === 0) {
      idle++
      if (idle >= 2) {
        const status: EnumerationStatus = seen.size > site.collection.records.length ? "ENUMERATION_COMPLETE" : "WINDOW_ONLY"
        // Restore the first window so later cases start from a known listing, not a recycled tail.
        await restoreStart(driver, site, scrolls)
        return {
          records: [...seen.values()],
          status: status === "WINDOW_ONLY" && (site.collection.virtualized || site.collection.pagination.kind !== "none")
            ? "END_NOT_OBSERVED"
            : status,
          windows,
          scrolls,
          loadMore,
          duplicateSightings,
          evidence: [...evidence, idle >= 2 ? "two windows in a row showed no new identity" : ""],
          observations,
        }
      }
    } else {
      idle = 0
    }
  }

  await restoreStart(driver, site, scrolls)
  const grew = seen.size > site.collection.records.length
  return {
    records: [...seen.values()],
    status: grew ? "ENUMERATION_PARTIAL" : "END_NOT_OBSERVED",
    windows,
    scrolls,
    loadMore,
    duplicateSightings,
    evidence: [...evidence, "enumeration stopped at its step bound"],
    observations,
  }
}

async function restoreStart(driver: DeviceDriver, site: CollectionSite, scrolls: number): Promise<void> {
  for (let up = 0; up < scrolls + 1; up++) {
    const observation = await driver.observe()
    const current = collectionOn(observation, site.collection) ?? site.collection
    const scope = containerQuery(observation, current)
    const resolved = scope ? resolveQuery(observation.root, scope) : undefined
    await driver.perform({
      type: "scroll",
      direction: "up",
      amount: 0.9,
      ...(resolved?.ok ? { target: { snapshotId: observation.snapshotId, elementId: resolved.node.id } } : {}),
    })
  }
}

/** Keep the first observation's record objects when the same identity is seen again. */
export function mergeEnumeratedRecords(site: CollectionSite, result: EnumerationResult): CollectionSite {
  const records = result.records.map(record => matchRecord([site.collection], record) ?? record)
  const known = new Set(site.collection.records.map(identityOf))
  const extra = records.filter(record => !known.has(identityOf(record)))
  return {
    ...site,
    collection: {
      ...site.collection,
      records: [...site.collection.records, ...extra],
      virtualized: site.collection.virtualized || extra.length > 0 || result.windows > 1,
      evidence: [...site.collection.evidence, ...result.evidence, `enumeration ${result.status}: ${result.records.length} distinct record(s)`],
    },
    windowObservations: result.observations,
  }
}
