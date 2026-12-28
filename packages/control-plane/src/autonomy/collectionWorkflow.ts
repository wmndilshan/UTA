import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { mkdirSync } from "node:fs"
import {
  flatten,
  labelOf,
  queryAll,
  type Action,
  type ActionResult,
  type DeviceDriver,
  type ElementQuery,
  type Observation,
  type UiNode,
} from "@uta/core"

export type CollectionRecordStatus = "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "BLOCKED" | "SKIPPED"

export interface VerifiedRecord {
  recordId?: string
  title: string
  fields: Record<string, string | number | boolean | null>
  sourceUrl: string
  listingUrl?: string
  verificationStatus: "detail_verified" | "listing_only" | "partial" | "blocked"
  evidence: string[]
}

export interface CollectionSubtask {
  id: string
  status: CollectionRecordStatus
  attempts: number
  error?: string
}

export interface CollectionCheckpoint {
  version: 1
  objective: string
  listingUrl: string
  currentUrl?: string
  completedIds: string[]
  records: VerifiedRecord[]
  subtasks: CollectionSubtask[]
  loadMoreIterations: number
  noProgressAttempts: number
  updatedAt: string
}

export interface CollectionWorkflowResult {
  status: "COMPLETED" | "PARTIAL" | "BLOCKED" | "FAILED"
  objective: string
  records: VerifiedRecord[]
  checkpoint: CollectionCheckpoint
  listingObservations: number
  detailVisits: number
  loadMoreIterations: number
  noProgressAttempts: number
  recoveryAttempts: number
  failures: string[]
}

export type CollectionPaginationStrategy = "load_more" | "next_page" | "infinite_scroll" | "auto"

export interface CollectionWorkflowOptions {
  driver: DeviceDriver
  objective: string
  listingUrl: string
  itemQuery: ElementQuery
  loadMoreQuery?: ElementQuery
  /** Numbered / Next page control. Used when strategy is next_page or auto. */
  nextPageQuery?: ElementQuery
  /**
   * Pagination strategy. `auto` prefers loadMoreQuery, then nextPageQuery, then
   * infinite scroll when neither control exists.
   */
  paginationStrategy?: CollectionPaginationStrategy
  targetCount: number
  checkpointPath?: string
  /** Maximum records to process in this invocation; useful for interruption tests. */
  stopAfter?: number
  maxLoadMoreIterations?: number
  maxNoProgressAttempts?: number
  maxActionAttempts?: number
  /** Stop (PARTIAL) once this many driver actions and observations were spent. */
  maxActions?: number
  identity?: (node: UiNode) => string
  /** Extract and verify only from the fresh detail observation. */
  extractDetail: (detail: Observation, expected: { recordId: string; listing: Observation; item: UiNode }) => VerifiedRecord
  /** Return to the listing after detail inspection; defaults to browser back. */
  returnToListing?: (driver: DeviceDriver) => Promise<void>
  onProgress?: (checkpoint: CollectionCheckpoint) => void
}

const now = () => new Date().toISOString()
const nodeText = (node: UiNode) => (node.name ?? node.text ?? node.value ?? "").replace(/\s+/g, " ").trim()

function defaultIdentity(node: UiNode): string {
  return node.testId ?? node.resourceId ?? node.href ?? `${node.role}:${nodeText(node)}`
}

function loadCheckpoint(path: string | undefined, options: CollectionWorkflowOptions): CollectionCheckpoint {
  if (path && existsSync(path)) {
    const saved = JSON.parse(readFileSync(path, "utf8")) as CollectionCheckpoint
    if (saved.version === 1 && saved.objective === options.objective && saved.listingUrl === options.listingUrl) return saved
  }
  return {
    version: 1,
    objective: options.objective,
    listingUrl: options.listingUrl,
    completedIds: [],
    records: [],
    subtasks: [],
    loadMoreIterations: 0,
    noProgressAttempts: 0,
    updatedAt: now(),
  }
}

function persist(path: string | undefined, checkpoint: CollectionCheckpoint, onProgress?: (checkpoint: CollectionCheckpoint) => void): void {
  checkpoint.updatedAt = now()
  if (path) {
    mkdirSync(dirname(resolve(path)), { recursive: true })
    writeFileSync(path, JSON.stringify(checkpoint, null, 2) + "\n")
  }
  onProgress?.(checkpoint)
}

function visibleItems(observation: Observation, query: ElementQuery): UiNode[] {
  return queryAll(observation.root, query).filter(node => node.enabled)
}

/**
 * General list/detail workflow driven entirely through DeviceDriver observations
 * and actions. It is intentionally selector-configured at the boundary so the
 * production engine contains no application-specific selectors.
 */
function resolveStrategy(options: CollectionWorkflowOptions): CollectionPaginationStrategy {
  if (options.paginationStrategy && options.paginationStrategy !== "auto") return options.paginationStrategy
  if (options.loadMoreQuery) return "load_more"
  if (options.nextPageQuery) return "next_page"
  return "infinite_scroll"
}

export async function runCollectionWorkflow(options: CollectionWorkflowOptions): Promise<CollectionWorkflowResult> {
  const checkpoint = loadCheckpoint(options.checkpointPath, options)
  const identity = options.identity ?? defaultIdentity
  const failures: string[] = []
  const maxLoadMore = options.maxLoadMoreIterations ?? 100
  const maxNoProgress = options.maxNoProgressAttempts ?? 2
  const maxAttempts = options.maxActionAttempts ?? 2
  const strategy = resolveStrategy(options)
  // Every trip to the driver costs budget; a workflow that cannot finish must stop, not spin.
  let actionsSpent = 0
  const act = async (action: Action): Promise<ActionResult> => {
    actionsSpent++
    return options.driver.perform(action)
  }
  const look = async (): Promise<Observation> => {
    actionsSpent++
    return options.driver.observe()
  }
  const outOfBudget = (): boolean => options.maxActions !== undefined && actionsSpent >= options.maxActions
  let listingObservations = 0
  let detailVisits = 0
  let recoveryAttempts = 0
  let noProgress = checkpoint.noProgressAttempts

  const completed = new Set(checkpoint.completedIds)
  const recordsById = new Map(checkpoint.records.filter(record => record.recordId).map(record => [record.recordId!, record]))
  const subtask = (id: string): CollectionSubtask => checkpoint.subtasks.find(item => item.id === id) ?? { id, status: "PENDING", attempts: 0 }
  const updateSubtask = (id: string, patch: Partial<CollectionSubtask>) => {
    const existing = subtask(id)
    checkpoint.subtasks = checkpoint.subtasks.filter(item => item.id !== id).concat({ ...existing, ...patch })
  }

  const paginateOnce = async (observation: Observation): Promise<{ observation: Observation; acted: boolean; changed: boolean }> => {
    const beforeIds = new Set(visibleItems(observation, options.itemQuery).map(identity))
    if (strategy === "load_more" && options.loadMoreQuery) {
      const control = queryAll(observation.root, options.loadMoreQuery).find(node => node.enabled)
      if (!control) return { observation, acted: false, changed: false }
      const clicked = await act({ type: "tap", target: { snapshotId: observation.snapshotId, elementId: control.id } })
      checkpoint.loadMoreIterations++
      if (!clicked.ok) { recoveryAttempts++; return { observation, acted: true, changed: false } }
    } else if (strategy === "next_page" && options.nextPageQuery) {
      const control = queryAll(observation.root, options.nextPageQuery).find(node => node.enabled)
      if (!control) return { observation, acted: false, changed: false }
      const clicked = await act({ type: "tap", target: { snapshotId: observation.snapshotId, elementId: control.id } })
      checkpoint.loadMoreIterations++
      if (!clicked.ok) { recoveryAttempts++; return { observation, acted: true, changed: false } }
    } else if (strategy === "infinite_scroll") {
      // Multiple bounded scrolls: virtualized/infinite lists often need more than one wheel tick.
      let scrolledOk = false
      for (let i = 0; i < 3; i++) {
        const scrolled = await act({ type: "scroll", direction: "down", amount: 0.95 })
        if (scrolled.ok) scrolledOk = true
        await act({ type: "wait", ms: 120 + i * 80 })
      }
      checkpoint.loadMoreIterations++
      if (!scrolledOk) { recoveryAttempts++; return { observation, acted: true, changed: false } }
    } else {
      return { observation, acted: false, changed: false }
    }
    let changed = false
    let next = observation
    for (let wait = 0; wait < 8; wait++) {
      await act({ type: "wait", ms: 150 + wait * 150 })
      next = await look()
      listingObservations++
      const afterIds = visibleItems(next, options.itemQuery).map(identity)
      changed = afterIds.some(id => !beforeIds.has(id)) || afterIds.length > beforeIds.size
      if (changed) break
    }
    return { observation: next, acted: true, changed }
  }

  const revealItem = async (recordId: string, initial: Observation): Promise<{ observation: Observation; item?: UiNode }> => {
    let observation = initial
    for (let attempt = 0; attempt <= maxLoadMore; attempt++) {
      const item = visibleItems(observation, options.itemQuery).find(candidate => identity(candidate) === recordId)
      if (item) return { observation, item }
      const page = await paginateOnce(observation)
      observation = page.observation
      if (!page.acted) break
      if (!page.changed) break
    }
    return { observation }
  }

  // A record that failed in this run is not tried again on the next pass: that only repeats
  // the same failure once per visible item. A later resume may retry it.
  const failedIds = new Set<string>()
  let budgetStop = false

  await act({ type: "navigate", url: options.listingUrl })

  while (completed.size < options.targetCount) {
    if (outOfBudget()) {
      failures.push(`action budget of ${options.maxActions} exhausted after ${completed.size} verified record(s)`)
      budgetStop = true
      break
    }
    let observation = await look()
    listingObservations++
    checkpoint.currentUrl = observation.app.location
    if (observation.app.blocker) {
      failures.push(`blocked: ${observation.app.blocker}`)
      persist(options.checkpointPath, checkpoint, options.onProgress)
      return { status: "BLOCKED", objective: options.objective, records: [...recordsById.values()], checkpoint, listingObservations, detailVisits, loadMoreIterations: checkpoint.loadMoreIterations, noProgressAttempts: noProgress, recoveryAttempts, failures }
    }

    const items = visibleItems(observation, options.itemQuery)
    let progressed = false
    let attempted = 0
    for (const item of items) {
      if (completed.size >= options.targetCount) break
      if (outOfBudget()) {
        failures.push(`action budget of ${options.maxActions} exhausted after ${completed.size} verified record(s)`)
        budgetStop = true
        break
      }
      const recordId = identity(item)
      if (!recordId || completed.has(recordId) || failedIds.has(recordId)) continue
      attempted++
      const task = subtask(recordId)
      updateSubtask(recordId, { status: "RUNNING", attempts: task.attempts + 1, error: undefined })
      persist(options.checkpointPath, checkpoint, options.onProgress)
      let detail: Observation | undefined
      let error: string | undefined
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const fresh = await look()
        const revealed = await revealItem(recordId, fresh)
        const revealedObservation = revealed.observation
        const freshItem = revealed.item
        if (!freshItem) { error = `record ${recordId} is no longer visible`; break }
        const acted = await act({ type: "tap", target: { snapshotId: revealedObservation.snapshotId, elementId: freshItem.id } })
        if (!acted.ok) { error = acted.failure?.message ?? `could not open ${recordId}`; recoveryAttempts++; continue }
        detail = await look()
        detailVisits++
        if (detail.app.blocker) { error = `blocked while opening ${recordId}: ${detail.app.blocker}`; break }
        try {
          const verified = options.extractDetail(detail, { recordId, listing: revealedObservation, item: freshItem })
          if (verified.recordId !== recordId || verified.verificationStatus !== "detail_verified") {
            error = `detail of ${recordId} not verified: ${verified.evidence.join("; ")}`
          } else {
            recordsById.set(recordId, verified)
            completed.add(recordId)
            checkpoint.completedIds = [...completed]
            checkpoint.records = [...recordsById.values()]
            updateSubtask(recordId, { status: "COMPLETED", attempts: attempt, error: undefined })
            progressed = true
            error = undefined
          }
        } catch (caught) {
          error = String(caught instanceof Error ? caught.message : caught)
        }
        actionsSpent++
        await (options.returnToListing ? options.returnToListing(options.driver) : act({ type: "back" }))
        observation = await look()
        listingObservations++
        checkpoint.currentUrl = observation.app.location
        break
      }
      if (error) {
        failures.push(error)
        failedIds.add(recordId)
        updateSubtask(recordId, { status: "FAILED", error })
        // A failed record is not marked complete, so a later checkpoint resume can retry it.
        if (detail && options.returnToListing === undefined) await act({ type: "navigate", url: options.listingUrl })
      }
      persist(options.checkpointPath, checkpoint, options.onProgress)
      if (options.stopAfter && detailVisits >= options.stopAfter) {
        checkpoint.noProgressAttempts = noProgress
        persist(options.checkpointPath, checkpoint, options.onProgress)
        return { status: completed.size >= options.targetCount ? "COMPLETED" : "PARTIAL", objective: options.objective, records: [...recordsById.values()], checkpoint, listingObservations, detailVisits, loadMoreIterations: checkpoint.loadMoreIterations, noProgressAttempts: noProgress, recoveryAttempts, failures }
      }
    }
    if (completed.size >= options.targetCount || budgetStop) break
    // Nothing left to try on screen: paginating a listing that cannot paginate would loop.
    if (attempted === 0 && !progressed) break
    if (!progressed) noProgress++
    else noProgress = 0
    if (noProgress > maxNoProgress) {
      failures.push("collection made no progress after bounded retries")
      break
    }
    if (checkpoint.loadMoreIterations >= maxLoadMore) break
    const page = await paginateOnce(observation)
    observation = page.observation
    if (!page.acted) break
    if (!page.changed) noProgress++
    persist(options.checkpointPath, checkpoint, options.onProgress)
  }
  checkpoint.noProgressAttempts = noProgress
  persist(options.checkpointPath, checkpoint, options.onProgress)
  const status = completed.size >= options.targetCount ? "COMPLETED" : failures.some(failure => failure.startsWith("blocked:")) ? "BLOCKED" : "PARTIAL"
  return { status, objective: options.objective, records: [...recordsById.values()], checkpoint, listingObservations, detailVisits, loadMoreIterations: checkpoint.loadMoreIterations, noProgressAttempts: noProgress, recoveryAttempts, failures }
}

export function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function writeVerifiedRecordsCsv(path: string, records: VerifiedRecord[], columns: string[]): void {
  mkdirSync(dirname(resolve(path)), { recursive: true })
  const lines = [columns.join(",")]
  for (const record of records) {
    const values: Record<string, unknown> = { recordId: record.recordId ?? "", title: record.title, sourceUrl: record.sourceUrl, listingUrl: record.listingUrl ?? "", verificationStatus: record.verificationStatus, evidence: record.evidence.join(" | "), ...record.fields }
    lines.push(columns.map(column => csvEscape(values[column])).join(","))
  }
  writeFileSync(path, `\uFEFF${lines.join("\n")}\n`, "utf8")
}
