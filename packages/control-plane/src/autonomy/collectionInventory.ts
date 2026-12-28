/**
 * Where collections of records are, and how to get to them.
 *
 * Multi-screen discovery visits screens; this reads the collections on each one and keeps the
 * navigation that reached it, so a case can start from the application's start and still open a
 * record two screens away. Nothing here drives the device: it is a reading of observations.
 */

import {
  discoverCollections,
  type CollectionRecord,
  type ElementQuery,
  type Observation,
  type TestStep,
  type UiCollection,
} from "@uta/core"
import { collectionKey, generateCollectionCases, type CollectionCasePlan, type ProvenancedTestCase } from "@uta/testgen"

/** One navigation tap from the application's start towards a screen. */
export interface NavHop {
  label: string
  query: ElementQuery
  /** The screen the control was observed on: where the tap is made, and where the query grounds. */
  screen: Observation
}

export interface ScreenVisit {
  observation: Observation
  /** Navigation from the application's start to this screen, in order. */
  path: NavHop[]
  /** Scrolls needed before the collections were visible (lazy lists render a window at a time). */
  scrolls: number
}

export interface CollectionSite {
  /** Stable across observations: the screen, the collection's kind, name and position. */
  collectionKey: string
  collection: UiCollection
  collectionIndex: number
  visit: ScreenVisit
  /** Steps that open this screen from the start; empty when the collection is on the start screen. */
  openSteps: TestStep[]
  /** Later windows of a virtualized or paged collection, kept so off-screen records stay grounded. */
  windowObservations?: Observation[]
}

/** The records that can be verified: told apart from the others, and with a read-only way in. */
export function actionableRecords(collection: UiCollection): CollectionRecord[] {
  return collection.records.filter(record => record.ambiguity === "none" && Boolean(record.title) && Boolean(record.open))
}

/**
 * Every collection on every visited screen. Two visits of one screen (before and after a scroll
 * that revealed a lazy list) yield the one where the collection shows more records.
 */
export function collectionSites(visits: ScreenVisit[]): CollectionSite[] {
  const sites: CollectionSite[] = []
  const byKey = new Map<string, CollectionSite>()
  for (const visit of visits) {
    // A screen is its location and the route that led to it: a single-activity app (Flutter)
    // keeps one location for every screen, and one list renders the same card layout on each.
    const route = visit.path.map(hop => hop.label).join(">")
    discoverCollections(visit.observation.root).forEach((collection, index) => {
      const key = `${visit.observation.app.location ?? ""}|${route}|${collectionKey(collection, index)}`
      const site: CollectionSite = {
        collectionKey: key,
        collection,
        collectionIndex: index,
        visit,
        // Navigation entries only. A record in a recycled or lazy list that was revealed by
        // scrolling is found again by the step's scroll-hunt on its label, from the list's top —
        // replaying a number of scrolls would land on whatever card happens to be in view.
        openSteps: visit.path.map(hop => ({
          action: `Open "${hop.label}"`,
          do: { type: "tap" as const, target: hop.query },
          expect: [{ kind: "appInForeground" as const }],
        })),
      }
      const previous = byKey.get(key)
      if (previous && collection.records.length <= previous.collection.records.length) return
      byKey.set(key, site)
      if (previous) sites[sites.indexOf(previous)] = site
      else sites.push(site)
    })
  }
  // The most promising first: records that can actually be opened, then the richest. Each site
  // gets an ordinal of its own for case keys: screens of a single-activity app share the same
  // collection label and layout, and their cases must never collide in reports or checkpoints.
  return sites
    .sort(
      (a, b) =>
        actionableRecords(b.collection).length - actionableRecords(a.collection).length ||
        b.collection.records.length - a.collection.records.length,
    )
    .map((site, ordinal) => ({ ...site, collectionIndex: ordinal }))
}

/** A case, what it was built to do, and the screen its targets were read from. */
export interface PlannedCollectionCase {
  provenance: ProvenancedTestCase
  plan: CollectionCasePlan
  site: CollectionSite
}

export interface PrepareOptions {
  sites: CollectionSite[]
  /** Records verified by an earlier session with this objective; they are not done again. */
  alreadyVerified?: Array<{ collectionKey: string; recordKey: string }>
}

export interface PreparedCollections {
  /** One identity-only case per collection: it proves the way in before more cases are built on it. */
  probes: PlannedCollectionCase[]
  /** The record each probe opens. */
  probeRecord: Map<string, { site: CollectionSite; record: CollectionRecord }>
}

/**
 * The first step for each collection: open one record and check its name is on the detail.
 * Nothing is assumed about what a detail repeats until this has run.
 */
export function prepareProbes(options: PrepareOptions): PreparedCollections {
  const probes: PlannedCollectionCase[] = []
  const probeRecord = new Map<string, { site: CollectionSite; record: CollectionRecord }>()
  const done = new Set((options.alreadyVerified ?? []).map(item => `${item.collectionKey}|${item.recordKey}`))
  for (const site of options.sites) {
    const record = actionableRecords(site.collection).find(candidate => !done.has(`${site.collectionKey}|${candidate.recordKey}`))
    if (!record) continue
    const { cases, plans } = generateCollectionCases({
      platform: site.visit.observation.platform,
      collection: site.collection,
      records: [record],
      openSteps: site.openSteps,
      includeMultiRecord: false,
      collectionIndex: site.collectionIndex,
      // A probe proves the way in with the record's name only; the learned contract comes later.
      caseSuffix: "-PROBE",
    })
    if (!cases[0] || !plans[0]) continue
    probes.push({ provenance: cases[0], plan: plans[0], site })
    probeRecord.set(cases[0].testCase.key, { site, record })
  }
  return { probes, probeRecord }
}
