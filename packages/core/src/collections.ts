import { flatten, labelOf, type UiNode } from "./ui"
import { isDestructiveLabel } from "./policy"
import type { ElementQuery } from "./query"
import {
  isPlaceholderValue,
  isStateMessage,
  isWeakIdentityValue,
  normalizeText,
  primaryLabel,
  splitMergedLabel,
  containsBounded,
  squashText,
  textKey,
  textLines,
  textSegments,
} from "./semantics"

/**
 * Collections of records — tables, grids, lists and card groups — read from an observation.
 *
 * Everything here is structural: roles, containment, geometry and the text a person can read.
 * No label vocabulary, language or application is assumed, so a Sinhala Flutter card list and a
 * Cloudscape table are described by the same model. What is returned is evidence, never a guess:
 * a record is "identifiable" only when something observed distinguishes it from its neighbours.
 */

export type CollectionKind = "table" | "grid" | "list" | "cards"
export type IdentitySource = "testId" | "resourceId" | "href" | "text" | "composite" | "none"
export type RecordAmbiguity = "none" | "duplicate_title" | "identical_records"
export type RecordActionKind = "open" | "control"
export type RecordActionBasis = "record-link" | "name-control" | "clickable-container" | "nested-control"

export interface RecordField {
  /** Column header (tables) — absent when the collection states no labels. */
  label?: string
  value: string
  nodeId: string
}

/** An interactive element that belongs to one record. `open` is a read-only way to its detail. */
export interface RecordAction {
  nodeId: string
  role: string
  label: string
  kind: RecordActionKind
  basis: RecordActionBasis
  /** The destructive-action policy recognises this label. Never opened automatically. */
  destructive?: boolean
}

export interface CollectionRecord {
  /** Container node. Snapshot-local: never persisted as an identity. */
  nodeId: string
  role: string
  /** What tells this record from the others; see IdentitySource for what it is made of. */
  recordKey: string
  identity: IdentitySource
  /** The text that names the record and is expected on its detail. */
  title: string
  /** Every distinct value a person can read on the record, reading order, control labels excluded. */
  segments: string[]
  fields: RecordField[]
  actions: RecordAction[]
  /** The preferred read-only way to the detail; absent when none was observed. */
  open?: RecordAction
  ambiguity: RecordAmbiguity
  /** 1 for a stable id, 0.9 for a unique title, 0.6 for a composite key, 0.2 when ambiguous. */
  confidence: number
}

export interface CollectionFilter {
  nodeId: string
  role: string
  label: string
  kind: "search" | "input"
}

export interface CollectionPagination {
  kind: "none" | "load_more" | "next_page"
  /** Node of the control, when one exists on screen. */
  nodeId?: string
  evidence: string
}

export interface UiCollection {
  kind: CollectionKind
  /** Table/grid node, or the parent whose repeated children are the records. */
  containerId: string
  containerRole: string
  /** Accessible name of the collection, else the nearest heading above it, else "". */
  label: string
  /** Column headers in order; empty for lists and cards. */
  columns: string[]
  records: CollectionRecord[]
  /** Matches the record containers (rows, cards) on a fresh observation of this screen. */
  recordQuery: ElementQuery
  /** Only a window of the collection is rendered (lazy lists); more records exist off screen. */
  virtualized: boolean
  pagination: CollectionPagination
  filters: CollectionFilter[]
  confidence: number
  evidence: string[]
}

const TABLE_ROLES = new Set(["table", "grid"])
const CELL_ROLES = new Set(["cell", "gridcell", "columnheader"])
/** Roles that can be the record container itself when they are what a person taps. */
const INTERACTIVE_CONTAINER_ROLES = new Set(["button", "link"])
const CONTROL_ROLES = new Set([
  "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "option", "combobox",
  "textbox", "searchbox", "slider", "spinbutton",
])
/** Roles that are controls or leaves in their own right and never contain a record. */
const NEVER_CONTAINER_ROLES = new Set([
  ...[...CONTROL_ROLES].filter(role => !INTERACTIVE_CONTAINER_ROLES.has(role)),
  "progressbar", "img", "heading", "columnheader", "cell", "text",
])
/** A repeated group inside one of these is a way of moving around, not a set of records. */
const NAVIGATION_CONTAINER_ROLES = new Set(["navigation", "tablist", "menu", "menubar", "toolbar", "banner"])
const SEARCH_ROLES = new Set(["searchbox", "textbox", "combobox"])
/** Below this a horizontal group is a row of chips or tabs, not a carousel of cards. */
const MIN_CAROUSEL_HEIGHT = 100
const MIN_CARD_HEIGHT = 120

interface TreeIndex {
  parent: Map<string, UiNode | undefined>
  /** Pre-order position: which of two elements comes first in reading order. */
  order: Map<string, number>
}

function indexTree(root: UiNode): TreeIndex {
  const parent = new Map<string, UiNode | undefined>()
  const order = new Map<string, number>()
  let next = 0
  const walk = (node: UiNode, above: UiNode | undefined): void => {
    parent.set(node.id, above)
    order.set(node.id, next++)
    node.children.forEach(child => walk(child, node))
  }
  walk(root, undefined)
  return { parent, order }
}

function withinNavigation(node: UiNode, index: TreeIndex): boolean {
  let current = index.parent.get(node.id)
  while (current) {
    if (NAVIGATION_CONTAINER_ROLES.has(current.role)) return true
    current = index.parent.get(current.id)
  }
  return false
}

const isScrollHost = (node: UiNode): boolean => node.role === "scrollview" || node.scrollable === true

/** A list inside a scroll view renders a window; records outside it are not on this observation. */
function inScrollable(node: UiNode, index: TreeIndex): boolean {
  if (isScrollHost(node)) return true
  let current = index.parent.get(node.id)
  while (current) {
    if (isScrollHost(current)) return true
    current = index.parent.get(current.id)
  }
  return false
}

/**
 * The scrolling host of a collection: the container itself or the nearest ancestor that
 * actually scrolls. A windowed web feed often wraps its records in a spacer, so the
 * collection's parent is not the element a scroll must move.
 */
export function collectionScrollHost(root: UiNode, collection: UiCollection): UiNode | undefined {
  const index = indexTree(root)
  let current: UiNode | undefined = flatten(root).find(node => node.id === collection.containerId)
  while (current) {
    if (isScrollHost(current)) return current
    current = index.parent.get(current.id)
  }
  return undefined
}

/** A query that names `host` again on a fresh observation. */
export function scrollHostQuery(host: UiNode, root: UiNode): ElementQuery {
  const sameRole = flatten(root).filter(node => node.role === host.role)
  const name = normalizeText(host.name)
  if (name && sameRole.filter(node => normalizeText(node.name) === name).length === 1) return { role: host.role, name }
  if (host.scrollable && sameRole.filter(node => node.scrollable).length === 1) {
    return { role: host.role, index: Math.max(0, sameRole.indexOf(host)) }
  }
  return { role: host.role, index: Math.max(0, sameRole.indexOf(host)) }
}

const isControl = (node: UiNode): boolean => CONTROL_ROLES.has(node.role) || node.clickable === true
const isInteractiveContainer = (node: UiNode): boolean => node.clickable === true || INTERACTIVE_CONTAINER_ROLES.has(node.role)

/** Outermost controls below `node`: a control inside a control counts once. */
function controlsOf(node: UiNode): UiNode[] {
  const found: UiNode[] = []
  const walk = (current: UiNode): void => {
    for (const child of current.children) {
      if (isControl(child)) found.push(child)
      else walk(child)
    }
  }
  walk(node)
  return found
}

/**
 * Whether a control carries the name of a plain container around it, as a Cloudscape title cell
 * does (`<td>Offer name<button>Offer name</button>`): the control is the record's name, so its
 * label is record text rather than an action caption. Only the container's own accessible name
 * counts — text a wrapper shows merely because it holds the control says nothing. Otherwise a
 * button in a box of its own would name itself, and "Delete" would pass for a title.
 */
function repeatsContainerText(control: UiNode, node: UiNode, index: TreeIndex): boolean {
  const label = squashText(labelOf(control))
  if (!label) return false
  let current: UiNode | undefined = index.parent.get(control.id) ?? node
  while (current) {
    if (!isControl(current) && squashText(current.name) === label) return true
    if (current.id === node.id) break
    current = index.parent.get(current.id)
  }
  return false
}

interface RecordScan {
  node: UiNode
  /** Record text with action captions ("Save", "Delete") removed. */
  segments: string[]
  values: string[]
  controls: UiNode[]
  /** Controls whose label is record text rather than an action caption. */
  naming: Set<string>
}

function scanRecord(node: UiNode, index: TreeIndex): RecordScan {
  const controls = controlsOf(node)
  // A link's text is content; a button's caption is content only when it carries a container's name.
  const naming = new Set(controls.filter(control => control.role === "link" || repeatsContainerText(control, node, index)).map(control => control.id))
  // Everything readable inside an action control is its caption, down to the "on" of a checkbox.
  const captions = controls
    .filter(control => !naming.has(control.id))
    .flatMap(control => [control, ...flatten(control).slice(1)])
    .flatMap(control => textLines([control.name, control.text, control.value].filter(Boolean).join("\n")))
    .map(textKey)
    .filter(Boolean)
  const segments = textSegments(node).filter(segment => !coveredByCaptions(segment, captions))
  const values = segments.flatMap(splitMergedLabel).filter(value => !isPlaceholderValue(value))
  return { node, segments, values, controls, naming }
}

/** Whether action captions account for the whole of a piece of text, spacing and separators aside. */
function coveredByCaptions(segment: string, captions: string[]): boolean {
  let rest = segment
  for (const caption of captions) {
    if (caption.length < 2) continue
    rest = rest.replace(new RegExp(escapeRegExp(caption), "gi"), "")
  }
  return squashText(rest).replace(/[\s,;|·•—–-]+/g, "") === ""
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Upper bounds of a record: a section holding a table, a landmark or dozens of controls is a page, not a record. */
const MAX_RECORD_CONTROLS = 12
const MAX_RECORD_VALUES = 30
const LANDMARK_ROLES = new Set(["main", "navigation", "banner", "contentinfo", "complementary", "tablist", ...TABLE_ROLES])

function isRecordSized(scan: RecordScan): boolean {
  return !flatten(scan.node).some(node => LANDMARK_ROLES.has(node.role)) && scan.controls.length <= MAX_RECORD_CONTROLS && richness(scan) <= MAX_RECORD_VALUES
}

/** Distinct values a record shows: how much there is to tell it by. */
const richness = (scan: RecordScan): number => new Set(scan.values.map(textKey)).size

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

const longest = (values: string[]): string => values.reduce((best, value) => (value.length > best.length ? value : best), "")

/** Title candidates, strongest first. The first that no other record has at the same priority wins. */
function titleCandidates(scan: RecordScan): string[] {
  const { node, segments, values, controls, naming } = scan
  const out: string[] = []
  const push = (value: string | undefined): void => {
    const text = normalizeText(value)
    if (text && !out.includes(text)) out.push(text)
  }
  const heading = flatten(node).find(child => child.role === "heading" && labelOf(child))
  if (heading) push(primaryLabel(heading))
  if (isInteractiveContainer(node)) {
    const pieces = textLines(labelOf(node)).flatMap(splitMergedLabel)
    // A merged label names several values; the longest is the most specific one.
    if (pieces.length >= 2 && longest(pieces).length >= 12) push(longest(pieces))
    push(primaryLabel(node))
  }
  for (const control of controls) if (naming.has(control.id)) push(primaryLabel(control))
  // No structural name: a record's title is its longest value more often than its first
  // (a bank code, a date and a status all come before the offer's name).
  push(longest(values))
  push(segments.find(segment => !isPlaceholderValue(segment)))
  return out
}

/**
 * The title is a record's strongest name, shared or not. A title another record also shows
 * makes the record ambiguous rather than differently named: it is told apart by a second
 * observed value (see recordContainerQuery), never by quietly adopting another column.
 */
function resolveTitles(candidates: string[][], texts: string[]): Array<{ title: string; ambiguity: RecordAmbiguity }> {
  const titles = candidates.map(list => list.find(candidate => !isWeakIdentityValue(candidate)) ?? list[0] ?? "")
  return titles.map((title, i) => {
    const shared = titles.some((other, j) => j !== i && textKey(other) === textKey(title))
    if (!shared) return { title, ambiguity: "none" }
    const twin = texts.some((other, j) => j !== i && other === texts[i])
    return { title, ambiguity: twin ? "identical_records" : "duplicate_title" }
  })
}

function uniqueAmong(value: string | undefined, all: Array<string | undefined>): string | undefined {
  return value && all.filter(other => other === value).length === 1 ? value : undefined
}

/**
 * Links that lead somewhere different on every record ("View details" with a record-specific
 * address) open the record. A link with the same address on every record leads away from them.
 */
function recordLinkIds(scans: RecordScan[]): Set<string> {
  const links = scans.flatMap(scan => scan.controls).filter(control => control.role === "link" && control.href)
  const ids = new Set<string>()
  for (const link of links) {
    const peers = links.filter(other => other !== link && textKey(primaryLabel(other)) === textKey(primaryLabel(link)))
    if (peers.length > 0 && peers.every(other => other.href !== link.href)) ids.add(link.id)
  }
  return ids
}

const labelMatchesTitle = (label: string, title: string): boolean => {
  const key = textKey(label)
  const wanted = textKey(title)
  return key.length > 0 && wanted.length > 0 && (key === wanted || (wanted.includes(key) && key.length >= wanted.length * 0.6))
}

function buildRecords(scans: RecordScan[], fields: RecordField[][]): CollectionRecord[] {
  const texts = scans.map(scan => textKey(scan.segments.join("\n")))
  const titles = resolveTitles(scans.map(titleCandidates), texts)
  const testIds = scans.map(scan => scan.node.testId)
  const resourceIds = scans.map(scan => scan.node.resourceId)
  const hrefs = scans.map(scan => scan.node.href)
  const recordLinks = recordLinkIds(scans)
  return scans.map((scan, i) => {
    const { title, ambiguity } = titles[i]!
    const node = scan.node
    const actions: RecordAction[] = []
    if (isInteractiveContainer(node)) {
      actions.push({ nodeId: node.id, role: node.role, label: primaryLabel(node), kind: "open", basis: "clickable-container" })
    }
    for (const control of scan.controls) {
      const label = primaryLabel(control)
      const destructive = isDestructiveLabel(label)
      // A control the destructive-action policy knows is never a way in, whatever it is called.
      if (!destructive && labelMatchesTitle(label, title)) {
        actions.push({ nodeId: control.id, role: control.role, label, kind: "open", basis: "name-control" })
      } else if (!destructive && recordLinks.has(control.id)) {
        actions.push({ nodeId: control.id, role: control.role, label, kind: "open", basis: "record-link" })
      } else {
        actions.push({ nodeId: control.id, role: control.role, label, kind: "control", basis: "nested-control", ...(destructive ? { destructive } : {}) })
      }
    }
    // The control that names the record is the surest way in; tapping the container comes last.
    const preference: RecordActionBasis[] = ["name-control", "record-link", "clickable-container"]
    const open = preference.map(basis => actions.find(action => action.kind === "open" && action.basis === basis)).find(Boolean)

    // Identity precedence: a stable id unique to this record, then its address, then its text.
    const testId = uniqueAmong(node.testId, testIds)
    const resourceId = uniqueAmong(node.resourceId, resourceIds)
    const href = uniqueAmong(node.href, hrefs)
    const composite = scan.segments.join(" | ")
    let recordKey = ""
    let identity: IdentitySource = "none"
    if (testId) { recordKey = testId; identity = "testId" }
    else if (resourceId) { recordKey = resourceId; identity = "resourceId" }
    else if (href) { recordKey = href; identity = "href" }
    else if (ambiguity === "none" && title) { recordKey = title; identity = "text" }
    else if (composite && !scans.some((other, j) => j !== i && other.segments.join(" | ") === composite)) { recordKey = composite; identity = "composite" }
    else recordKey = texts[i] ?? ""
    const confidence = identity === "none" ? 0.2 : identity === "composite" ? 0.6 : identity === "text" ? 0.9 : 1
    return { nodeId: node.id, role: node.role, recordKey, identity, title, segments: scan.segments, fields: fields[i] ?? [], actions, open, ambiguity, confidence }
  })
}

function nodeById(root: UiNode, id: string): UiNode {
  const found = flatten(root).find(node => node.id === id)
  if (!found) throw new Error(`node ${id} is not in this observation`)
  return found
}

/** The closest heading above `node` in reading order: what a person would call this section. */
function headingAbove(node: UiNode, root: UiNode, index: TreeIndex): string | undefined {
  const at = index.order.get(node.id) ?? 0
  return flatten(root)
    .filter(candidate => (index.order.get(candidate.id) ?? 0) < at && candidate.role === "heading" && labelOf(candidate))
    .map(candidate => normalizeText(labelOf(candidate)))
    .reverse()[0]
}

/** Load-more and next-page controls on screen, by wording or by arrow glyph. */
function paginationControls(root: UiNode): UiNode[] {
  const controls = flatten(root).filter(
    node => node.enabled && (node.role === "button" || node.role === "link") && !isWeakIdentityValue(primaryLabel(node)),
  )
  const loadMore = controls.filter(node => /load\s*more|show\s*more|see\s*more|view\s*more/i.test(primaryLabel(node)))
  if (loadMore.length) return loadMore
  return controls.filter(node => /^(next|older|forward)( page| results)?$/i.test(primaryLabel(node)) || /^[›»→⟩▷>]{1,2}$/.test(primaryLabel(node)))
}

const isLoadMoreLabel = (label: string): boolean => /load\s*more|show\s*more|see\s*more|view\s*more/i.test(label)

function detectPagination(root: UiNode, exclude: Set<string>): CollectionPagination {
  const control = paginationControls(root).find(node => !exclude.has(node.id))
  if (!control) return { kind: "none", evidence: "no pagination control on screen" }
  const kind: CollectionPagination["kind"] = isLoadMoreLabel(primaryLabel(control)) ? "load_more" : "next_page"
  return { kind, nodeId: control.id, evidence: `control "${primaryLabel(control)}"` }
}

/**
 * Whether a container is a paging control rather than a record: it is (or holds) a load-more or
 * next control and shows nothing else. A record that offers "View more" among its other values
 * is a record whose way in happens to be worded like paging.
 */
function pagesOnly(node: UiNode, pagers: Set<string>, index: TreeIndex): boolean {
  return pagers.size > 0 && flatten(node).some(part => pagers.has(part.id)) && richness(scanRecord(node, index)) < 2
}

function detectFilters(root: UiNode, index: TreeIndex): CollectionFilter[] {
  return flatten(root)
    .filter(node => node.enabled && SEARCH_ROLES.has(node.role) && !withinNavigation(node, index))
    .map(node => ({ nodeId: node.id, role: node.role, label: normalizeText(labelOf(node) || node.placeholder), kind: node.role === "searchbox" ? "search" as const : "input" as const }))
}

function claimRecords(claimed: Set<string>, root: UiNode, records: CollectionRecord[]): void {
  for (const record of records) for (const part of flatten(nodeById(root, record.nodeId))) claimed.add(part.id)
}

/**
 * A row standing in for content: a loading or empty-result message in a single cell spanning a
 * table with several columns. A one-row table whose row has the columns' cells is a real record.
 */
function isStateRow(row: UiNode, columnCount: number, index: TreeIndex): boolean {
  if (columnCount < 2) return false
  const cells = row.children.filter(child => CELL_ROLES.has(child.role))
  if (cells.length > 1) return false
  return isStateMessage(textSegments(row).join(" "))
}

function tableCollection(
  table: UiNode,
  root: UiNode,
  index: TreeIndex,
  ordinal: number,
  tableNames: string[],
  pagers: Set<string>,
): UiCollection | undefined {
  const rows: UiNode[] = []
  const collect = (within: UiNode): void => {
    for (const child of within.children) {
      if (child.role === "row") rows.push(child)
      else if (!TABLE_ROLES.has(child.role)) collect(child)
    }
  }
  collect(table)
  const headerRow = rows.find(row => row.children.some(child => child.role === "columnheader"))
  const headerNodes = headerRow ? headerRow.children.filter(child => child.role === "columnheader") : []
  const headers = headerNodes.map(header => normalizeText(labelOf(header)))
  // A row that is only a "Load more" control pages the table; a loading or empty-result notice
  // stands in for rows. Neither is a record.
  const body = rows.filter(
    row =>
      row !== headerRow &&
      !isPlaceholderValue(textSegments(row).join(" ")) &&
      !pagesOnly(row, pagers, index) &&
      !isStateRow(row, headerNodes.length || headers.length, index),
  )
  if (body.length === 0) return undefined
  const scans = body.map(row => scanRecord(row, index))
  const fields = body.map(row =>
    row.children.filter(cell => CELL_ROLES.has(cell.role)).flatMap((cell, position) => {
      const value = normalizeText(scanRecord(cell, index).segments.join(" "))
      if (isPlaceholderValue(value)) return []
      const label = headers[position] && textKey(headers[position]) !== textKey(value) ? headers[position] : undefined
      return [{ ...(label ? { label } : {}), value, nodeId: cell.id }]
    }),
  )
  const records = buildRecords(scans, fields)
  const name = normalizeText(table.name)
  const namedUniquely = Boolean(name) && tableNames.filter(other => other === name).length === 1
  const scope: ElementQuery = namedUniquely ? { role: table.role, name } : { role: table.role, index: ordinal }
  return {
    kind: table.role === "grid" ? "grid" : "table",
    containerId: table.id,
    containerRole: table.role,
    label: name || headingAbove(table, root, index) || "",
    columns: headers,
    records,
    recordQuery: { role: "row", within: scope },
    virtualized: false,
    pagination: detectPagination(root, new Set(records.flatMap(record => flatten(nodeById(root, record.nodeId)).map(node => node.id)))),
    filters: detectFilters(root, index),
    confidence: headerNodes.length > 0 ? 0.95 : 0.8,
    evidence: [
      `${body.length} rows with text${headerNodes.length ? ` under ${headerNodes.length} column headers` : ""} in a ${table.role}`,
      ...records.slice(0, 4).map(record => `${record.identity}: ${record.title.slice(0, 60)}`),
    ],
  }
}

type Layout = "vertical" | "horizontal" | "grid" | "unknown"

/** How the members of a group are arranged, from their centres: stacked, side by side, or both. */
function layoutOf(group: UiNode[]): Layout {
  if (group.length < 2 || group.some(node => !node.bounds)) return "unknown"
  let stacked = false
  let sideBySide = false
  for (let i = 1; i < group.length; i++) {
    const a = group[i - 1]!.bounds!
    const b = group[i]!.bounds!
    const dy = Math.abs(b.y + b.height / 2 - (a.y + a.height / 2))
    const dx = Math.abs(b.x + b.width / 2 - (a.x + a.width / 2))
    const tolerance = Math.max(a.height, b.height) * 0.5
    if (dy > tolerance) stacked = true
    if (dx > tolerance) sideBySide = true
  }
  if (stacked && sideBySide) return "grid"
  if (stacked) return "vertical"
  if (sideBySide) return "horizontal"
  return "unknown"
}

/**
 * Splits a same-role run of siblings whose sizes say they are different kinds of thing. The
 * band is wide on purpose: a lazy list clips its first card at the edge of the viewport, and
 * a clipped card is still a card. Only something plainly another size (a chip among cards,
 * a header bar above the content) is separated.
 */
function splitByHeight(group: UiNode[]): UiNode[][] {
  if (group.length < 2 || group.some(node => !node.bounds)) return [group]
  const middle = median(group.map(node => node.bounds!.height))
  if (middle <= 0) return [group]
  const alike = group.filter(node => node.bounds!.height >= middle * 0.35 && node.bounds!.height <= middle * 3)
  const others = group.filter(node => !alike.includes(node))
  // Nothing near the median, or nothing left over: the run is one kind of thing as far as size can say.
  if (alike.length === 0 || others.length === 0) return [group]
  return [...splitByHeight(others), ...(alike.length >= 2 ? [alike] : [])]
}

function siblingGroups(parent: UiNode): UiNode[][] {
  const groups: UiNode[][] = []
  let current: UiNode[] = []
  for (const child of parent.children) {
    const key = `${child.role}|${child.clickable === true ? 1 : 0}`
    if (current.length && `${current[0]!.role}|${current[0]!.clickable === true ? 1 : 0}` !== key) {
      groups.push(...splitByHeight(current))
      current = []
    }
    current.push(child)
  }
  if (current.length) groups.push(...splitByHeight(current))
  return groups.filter(group => group.length >= 2)
}

function groupCollection(parent: UiNode, group: UiNode[], root: UiNode, index: TreeIndex, pagers: Set<string>): UiCollection | undefined {
  if (group.some(node => NEVER_CONTAINER_ROLES.has(node.role))) return undefined
  if (withinNavigation(parent, index) || group.some(node => withinNavigation(node, index))) return undefined
  const layout = layoutOf(group)
  const middle = median(group.map(node => node.bounds?.height ?? 0))
  // Side by side and short is a row of tabs or filter chips; tabs also mark one of their own selected.
  if (layout === "horizontal" && (middle < MIN_CAROUSEL_HEIGHT || group.some(node => node.selected === true))) return undefined
  // A "Load more" that sits among the records is the list's paging control, not a record.
  const kept = group.filter(node => !pagesOnly(node, pagers, index))
  if (kept.length < 2) return undefined
  const scans = kept.map(node => scanRecord(node, index))
  const canOpen = scans.some(scan => isInteractiveContainer(scan.node) || scan.controls.length > 0)
  // A record shows several values and can be opened, or shows enough to be worth reading alone.
  // Side by side that is not enough: tabs and chips also stack two lines and take a tap.
  const recordLike = scans.filter(scan => {
    if (!isRecordSized(scan)) return false
    const depth = richness(scan)
    // A record can be opened, or is tagged as one by a test id of its own.
    const affordance = isInteractiveContainer(scan.node) || scan.controls.length > 0 || Boolean(scan.node.testId || scan.node.href)
    if (layout === "horizontal") {
      return depth >= 3 || scan.node.children.some(child => !isControl(child)) || primaryLabel(scan.node).length >= 60
    }
    return depth >= 2 && (affordance || depth >= 3)
  })
  if (recordLike.length < 2 || recordLike.length * 2 < scans.length) return undefined
  // The controls records carry are the same from one record to the next (every card its Save).
  // Panels that each bring a button of their own are a dashboard, not records.
  const captions = scans.map(scan => scan.controls.filter(control => !scan.naming.has(control.id)).map(control => textKey(primaryLabel(control))).filter(Boolean))
  const sharedCaption = captions.some((own, i) => own.some(caption => captions.some((other, j) => j !== i && other.includes(caption))))
  if (captions.every(own => own.length > 0) && !sharedCaption) return undefined
  // With no way in anywhere there is nothing to open; a pair of tiles or a stack of labelled
  // facts on a detail page is not a collection of records.
  if (!canOpen && (scans.length < 3 || scans.some(scan => richness(scan) < 3))) return undefined
  // Members that show nothing (a spacer that shares the role) are not records. Among rich
  // records, one that shows a bare label is something else (a control worded in another tongue).
  const showing = scans.filter(scan => isRecordSized(scan) && richness(scan) >= 1)
  const typical = median(showing.map(richness))
  const members = showing.filter(scan => richness(scan) >= (typical >= 4 ? Math.floor(typical / 2) : 1))
  const records = buildRecords(members, members.map(() => []))
  const name = normalizeText(parent.name)
  const sameRole = flatten(root).filter(node => node.role === parent.role)
  const scope: ElementQuery = name && sameRole.filter(node => normalizeText(node.name) === name).length === 1
    ? { role: parent.role, name }
    : { role: parent.role, index: Math.max(0, sameRole.indexOf(parent)) }
  // A test id or resource id every record shares names the kind of record on a fresh observation.
  const shared = (attribute: "testId" | "resourceId"): string | undefined => {
    const value = members[0]!.node[attribute]
    return value && members.every(scan => scan.node[attribute] === value) ? value : undefined
  }
  const recordQuery: ElementQuery = {
    ...(shared("testId") ? { testId: shared("testId") } : shared("resourceId") ? { resourceId: shared("resourceId") } : { role: members[0]!.node.role }),
    within: scope,
  }
  const kind: CollectionKind = middle >= MIN_CARD_HEIGHT || kept.some(node => node.role === "article" || node.children.some(child => child.role === "img"))
    ? "cards"
    : "list"
  return {
    kind,
    containerId: parent.id,
    containerRole: parent.role,
    label: name || headingAbove(kept[0]!, root, index) || "",
    columns: [],
    records,
    recordQuery,
    virtualized: isScrollHost(parent) || inScrollable(parent, index),
    pagination: detectPagination(root, new Set(kept.flatMap(node => flatten(node).map(part => part.id)))),
    filters: detectFilters(root, index),
    confidence: !canOpen ? 0.5 : kind === "cards" ? 0.8 : 0.75,
    evidence: [
      `${kept.length} repeated ${kept[0]!.role} siblings laid out ${layout} under a ${parent.role}`,
      ...(group.length > kept.length ? [`${group.length - kept.length} sibling(s) left out: a paging control, not a record`] : []),
      ...records.slice(0, 4).map(record => `${record.identity}: ${record.title.slice(0, 60)}`),
    ],
  }
}

/**
 * Every collection of records on screen, largest first. A screen with no table, list or card
 * group yields an empty list: that is a finding ("no collection here"), not an error.
 */
export function discoverCollections(root: UiNode): UiCollection[] {
  const flat = flatten(root)
  const index = indexTree(root)
  const out: UiCollection[] = []
  const claimed = new Set<string>()
  const tableNames = flat.filter(node => TABLE_ROLES.has(node.role) && node.name).map(node => normalizeText(node.name))
  const pagers = new Set(paginationControls(root).map(node => node.id))
  let ordinal = 0
  for (const node of flat) {
    if (!TABLE_ROLES.has(node.role)) continue
    const collection = tableCollection(node, root, index, ordinal++, tableNames, pagers)
    if (!collection) continue
    out.push(collection)
    claimRecords(claimed, root, collection.records)
  }
  for (const parent of flat) {
    if (TABLE_ROLES.has(parent.role)) continue
    for (const group of siblingGroups(parent)) {
      if (group.some(node => claimed.has(node.id))) continue
      const collection = groupCollection(parent, group, root, index, pagers)
      if (!collection) continue
      out.push(collection)
      claimRecords(claimed, root, collection.records)
    }
  }
  return out.sort((a, b) => b.records.length - a.records.length || b.confidence - a.confidence)
}

/**
 * Finds a record again on a fresh observation — after a filter, a scroll or a re-render — by
 * what distinguishes it, never by where it was. Node ids and positions may all have changed.
 */
export function matchRecord(collections: UiCollection[], record: CollectionRecord): CollectionRecord | undefined {
  const key = textKey(record.recordKey)
  const byKey = collections.flatMap(collection => collection.records).find(candidate => textKey(candidate.recordKey) === key)
  if (byKey) return byKey
  const title = textKey(record.title)
  const byTitle = title ? collections.flatMap(collection => collection.records).filter(candidate => textKey(candidate.title) === title) : []
  return byTitle.length === 1 ? byTitle[0] : undefined
}

/**
 * A query that names one record container on a fresh observation: its role plus the observed
 * text that distinguishes it. When the title is shared with another record, a second value that
 * only this record shows is added.
 */
export function recordContainerQuery(record: CollectionRecord, collection: UiCollection): ElementQuery {
  const role = record.role
  const title = record.title
  const titleUnique = Boolean(title) && collection.records.filter(other => textKey(other.title) === textKey(title)).length === 1
  if (titleUnique) return { role, hasText: title }
  const twins = collection.records.filter(other => other.nodeId !== record.nodeId && textKey(other.title) === textKey(title))
  const distinguishing = record.segments.flatMap(splitMergedLabel).find(value =>
    !isWeakIdentityValue(value) && twins.every(twin => !textKey(twin.segments.join(" ")).includes(textKey(value))),
  )
  if (title && distinguishing) return { role, hasText: [title, distinguishing] }
  if (distinguishing) return { role, hasText: distinguishing }
  return { role, hasText: record.segments.join(" ") }
}

/** The element to act on to reach a record's detail: its own control inside the record, or the record itself. */
export function recordOpenQuery(record: CollectionRecord, collection: UiCollection): ElementQuery | undefined {
  if (!record.open) return undefined
  const container = recordContainerQuery(record, collection)
  return record.open.basis === "clickable-container" ? container : { role: record.open.role, name: record.open.label, within: container }
}

/**
 * Whether a detail screen shows the record's title somewhere other than a list of records: the
 * listing row still on screen behind a drawer must not pass for the record's detail.
 */
export function detailShowsRecord(detailRoot: UiNode, record: CollectionRecord): { shown: boolean; where: "heading" | "text" | "none"; outsideCollection: boolean } {
  const title = textKey(record.title)
  if (!title) return { shown: false, where: "none", outsideCollection: false }
  const inCollection = new Set(
    discoverCollections(detailRoot).flatMap(collection =>
      collection.records.flatMap(member => flatten(nodeById(detailRoot, member.nodeId)).map(node => node.id)),
    ),
  )
  // Page chrome (navigation, banner, footer) names sections of the application, not this record:
  // a record whose title matches a sidebar entry is not shown by the sidebar's link.
  const CHROME_ROLES = new Set([...NAVIGATION_CONTAINER_ROLES, "contentinfo"])
  const parent = new Map<string, UiNode>()
  for (const node of flatten(detailRoot)) for (const child of node.children) parent.set(child.id, node)
  const inChrome = (node: UiNode): boolean => {
    let current: UiNode | undefined = node
    while (current) {
      if (CHROME_ROLES.has(current.role)) return true
      current = parent.get(current.id)
    }
    return false
  }
  let where: "heading" | "text" | "none" = "none"
  let outside = false
  for (const node of flatten(detailRoot)) {
    if (inChrome(node)) continue
    if (!containsBounded(textKey([node.name, node.text, node.value].filter(Boolean).join(" ")), title)) continue
    if (node.role === "heading") where = "heading"
    else if (where === "none") where = "text"
    if (!inCollection.has(node.id)) outside = true
  }
  return { shown: where !== "none", where, outsideCollection: outside }
}
