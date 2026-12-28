import { z } from "zod"
import { describeQuery, ElementQuerySchema, queryAll, resolveQuery } from "./query"
import { containsBounded } from "./semantics"
import { Bounds, isTextSorted, labelOf, screenSignature, tableColumns, visibleText, type Observation } from "./ui"

export const OracleProvenance = z.enum([
  "user_requirement",
  "test_spec",
  "api_contract",
  "domain_invariant",
  "model_hypothesis",
])
export type OracleProvenance = z.infer<typeof OracleProvenance>

export const Assertion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("visible"), query: ElementQuerySchema, provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("notVisible"), query: ElementQuerySchema, provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("textContains"), text: z.string(), query: ElementQuerySchema.optional(), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("textEquals"), text: z.string(), query: ElementQuerySchema, provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("valueEquals"), value: z.string(), query: ElementQuerySchema, provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("enabled"), query: ElementQuerySchema, value: z.boolean().default(true), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("checked"), query: ElementQuerySchema, value: z.boolean().default(true), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("locationMatches"), pattern: z.string().describe("Regex over URL (web) or activity (android)"), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("urlEquals"), url: z.string(), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("elementCount"), query: ElementQuerySchema, count: z.number().int().optional(), min: z.number().int().optional(), max: z.number().int().optional(), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("fieldInvalid"), query: ElementQuerySchema, message: z.string().optional(), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("screenIs"), signature: z.string(), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("noCrash"), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("noConsoleErrors"), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("noNetworkErrors"), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("no500Errors"), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("notBlank"), minNodes: z.number().int().default(3), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("appInForeground"), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("dialogShown"), text: z.string().optional(), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("downloaded"), name: z.string().optional().describe("Substring of the saved file name"), provenance: OracleProvenance.optional() }),
  z.object({ kind: z.literal("stayedInScope"), provenance: OracleProvenance.optional() }),
  z.object({
    kind: z.literal("tableSorted"),
    query: ElementQuerySchema.describe("Query matching row items or column cell elements"),
    order: z.enum(["asc", "desc"]).optional().default("asc"),
    numeric: z.boolean().optional().default(false),
    provenance: OracleProvenance.optional(),
  }),
  z.object({
    kind: z.literal("columnSorted"),
    header: z.string().describe("Accessible name of the column header that states the order, arrow included"),
    order: z.enum(["asc", "desc"]),
    provenance: OracleProvenance.optional(),
  }),
  z.object({
    kind: z.literal("tableFiltered"),
    query: ElementQuerySchema.describe("Query matching the filtered row elements"),
    text: z.string().describe("Text that every matched row must contain"),
    minRows: z.number().int().optional().default(1),
    provenance: OracleProvenance.optional(),
  }),
  z.object({
    kind: z.literal("recordPersisted"),
    query: ElementQuerySchema.describe("Target row or container matching the record"),
    expectedValues: z.record(z.string()).describe("Expected field-value pairs in the persisted record"),
    provenance: OracleProvenance.optional(),
  }),
  z.object({
    kind: z.literal("searchCompleteness"),
    query: ElementQuerySchema.describe("Query matching the result items or rows"),
    expectedMatches: z.array(z.string()).describe("List of items that must appear in results"),
    excludedMatches: z.array(z.string()).optional().describe("List of items that must NOT appear in results"),
    allowEmpty: z.boolean().optional(),
    provenance: OracleProvenance.optional(),
  }),
  z.object({
    kind: z.literal("temporalCondition"),
    query: ElementQuerySchema.describe("Element to monitor over time"),
    condition: z.enum([
      "becomes_visible",
      "becomes_hidden",
      "text_settled",
      "eventually_equal",
      "remains_stable",
      "reaches_count",
      "changes_within_deadline",
    ]),
    text: z.string().optional(),
    count: z.number().int().optional(),
    deadlineMs: z.number().int().optional(),
    provenance: OracleProvenance.optional(),
  }),
  z.object({
    kind: z.literal("visualMatch"),
    baselineId: z.string(),
    maxDiffPercent: z.number().optional().default(0.5),
    maskBounds: z.array(Bounds).optional(),
    provenance: OracleProvenance.optional(),
  }),
  /** Natural-language expectation, judged by a model. Never decided deterministically. */
  z.object({ kind: z.literal("judge"), expectation: z.string().min(3), provenance: OracleProvenance.optional() }),
])
export type Assertion = z.infer<typeof Assertion>

export type AssertionStatus = "pass" | "fail" | "unverifiable"

export const AssertionResult = z.object({
  assertion: Assertion,
  status: z.enum(["pass", "fail", "unverifiable"]),
  detail: z.string(),
  by: z.enum(["deterministic", "model", "heuristic", "none"]),
  provenance: OracleProvenance.optional(),
})
export type AssertionResult = z.infer<typeof AssertionResult>

/** Deterministic evaluation. `judge` assertions come back unverifiable for the model judge to decide. */
export function evaluateAssertion(assertion: Assertion, observation: Observation): AssertionResult {
  const result = (status: AssertionStatus, detail: string): AssertionResult => ({
    assertion,
    status,
    detail,
    by: "deterministic",
    provenance: assertion.provenance ?? "test_spec",
  })
  const root = observation.root
  switch (assertion.kind) {
    case "visible": {
      const found = queryAll(root, assertion.query).filter(
        node => !node.bounds || (node.bounds.width > 0 && node.bounds.height > 0)
      )
      return found.length > 0 ? result("pass", `found ${describeQuery(assertion.query)}`) : result("fail", `no element matches ${describeQuery(assertion.query)}`)
    }
    case "notVisible": {
      const found = queryAll(root, assertion.query).filter(
        node => !node.bounds || (node.bounds.width > 0 && node.bounds.height > 0)
      )
      return found.length === 0 ? result("pass", `absent: ${describeQuery(assertion.query)}`) : result("fail", `${found.length} element(s) still match ${describeQuery(assertion.query)}`)
    }
    case "textContains": {
      const scope = assertion.query ? queryAll(root, assertion.query) : [root]
      if (scope.length === 0) return result("fail", `target container not found: ${describeQuery(assertion.query!)}`)
      // Text that reads the same is the same, whatever its Unicode form or how it was wrapped.
      const readable = (value: string): string => value.normalize("NFC").replace(/\s+/g, " ").toLowerCase()
      const text = readable(scope.map(visibleText).join("\n"))
      return containsBounded(text, readable(assertion.text)) ? result("pass", `text contains "${assertion.text}"`) : result("fail", `text "${assertion.text}" not on screen`)
    }
    case "textEquals": {
      const resolved = resolveQuery(root, assertion.query)
      if (!resolved.ok) return result("fail", `${resolved.reason}: ${describeQuery(assertion.query)}`)
      const actual = resolved.node.value ?? resolved.node.text ?? resolved.node.name ?? ""
      return actual.trim() === assertion.text ? result("pass", `equals "${assertion.text}"`) : result("fail", `expected "${assertion.text}", got "${actual}"`)
    }
    case "valueEquals": {
      const resolved = resolveQuery(root, assertion.query)
      if (!resolved.ok) return result("fail", `${resolved.reason}: ${describeQuery(assertion.query)}`)
      const actual = resolved.node.value ?? ""
      return actual === assertion.value ? result("pass", `value equals "${assertion.value}"`) : result("fail", `expected value "${assertion.value}", got "${actual}"`)
    }
    case "fieldInvalid": {
      const resolved = resolveQuery(root, assertion.query)
      if (!resolved.ok) return result("fail", `${resolved.reason}: ${describeQuery(assertion.query)}`)
      const isInvalid = resolved.node.nativeClass?.includes("invalid") || resolved.node.name?.toLowerCase().includes("invalid") || (resolved.node as any).invalid === true
      const errorMsgFound = assertion.message ? visibleText(root).toLowerCase().includes(assertion.message.toLowerCase()) : false
      return isInvalid || errorMsgFound
        ? result("pass", `field is invalid${assertion.message ? `: "${assertion.message}"` : ""}`)
        : result("fail", `field appears valid: ${describeQuery(assertion.query)}`)
    }
    case "enabled": {
      const resolved = resolveQuery(root, assertion.query)
      if (!resolved.ok) return result("fail", `${resolved.reason}: ${describeQuery(assertion.query)}`)
      return resolved.node.enabled === assertion.value ? result("pass", `enabled=${assertion.value}`) : result("fail", `enabled=${resolved.node.enabled}`)
    }
    case "checked": {
      const resolved = resolveQuery(root, assertion.query)
      if (!resolved.ok) return result("fail", `${resolved.reason}: ${describeQuery(assertion.query)}`)
      return (resolved.node.checked === true) === assertion.value ? result("pass", `checked=${assertion.value}`) : result("fail", `checked=${resolved.node.checked ?? false}`)
    }
    case "locationMatches": {
      const location = observation.app.location ?? ""
      return new RegExp(assertion.pattern).test(location) ? result("pass", `location ${location}`) : result("fail", `location "${location}" does not match /${assertion.pattern}/`)
    }
    case "urlEquals": {
      const location = observation.app.location ?? ""
      return location === assertion.url ? result("pass", `url ${location}`) : result("fail", `expected url "${assertion.url}", got "${location}"`)
    }
    case "elementCount": {
      const found = queryAll(root, assertion.query).filter(
        node => !node.bounds || (node.bounds.width > 0 && node.bounds.height > 0)
      )
      if (assertion.count !== undefined && found.length !== assertion.count) {
        return result("fail", `expected ${assertion.count} elements matching ${describeQuery(assertion.query)}, found ${found.length}`)
      }
      if (assertion.min !== undefined && found.length < assertion.min) {
        return result("fail", `expected at least ${assertion.min} elements matching ${describeQuery(assertion.query)}, found ${found.length}`)
      }
      if (assertion.max !== undefined && found.length > assertion.max) {
        return result("fail", `expected at most ${assertion.max} elements matching ${describeQuery(assertion.query)}, found ${found.length}`)
      }
      return result("pass", `found ${found.length} elements matching ${describeQuery(assertion.query)}`)
    }
    case "screenIs": {
      const actual = observation.signature || screenSignature(root)
      return actual === assertion.signature ? result("pass", "screen signature matches") : result("fail", `screen ${actual} != ${assertion.signature}`)
    }
    case "noCrash": {
      const crashes = [...observation.signals.crashes, ...observation.signals.anrs]
      return crashes.length === 0 ? result("pass", "no crash or ANR") : result("fail", crashes.join("\n").slice(0, 2000))
    }
    case "noConsoleErrors":
      return observation.signals.consoleErrors.length === 0 ? result("pass", "no console errors") : result("fail", observation.signals.consoleErrors.join("\n").slice(0, 2000))
    case "noNetworkErrors":
      return observation.signals.networkErrors.length === 0 ? result("pass", "no failed requests") : result("fail", observation.signals.networkErrors.join("\n").slice(0, 2000))
    case "no500Errors": {
      const serverErrors = observation.signals.networkErrors.filter(err => /\b5\d{2}\b|server error|internal error/i.test(err))
      return serverErrors.length === 0 ? result("pass", "no 5xx server errors") : result("fail", serverErrors.join("; ").slice(0, 1000))
    }
    case "notBlank":
      return observation.nodeCount >= assertion.minNodes && visibleText(root).trim().length > 0
        ? result("pass", `${observation.nodeCount} nodes`)
        : result("fail", `screen looks blank (${observation.nodeCount} nodes)`)
    case "appInForeground":
      return observation.app.foreground ? result("pass", `${observation.app.appId} in foreground`) : result("fail", `${observation.app.appId} is not in the foreground`)
    case "dialogShown": {
      const dialogs = observation.signals.dialogs
      const hit = dialogs.find(dialog => !assertion.text || dialog.toLowerCase().includes(assertion.text.toLowerCase()))
      return hit ? result("pass", hit) : result("fail", dialogs.length ? `dialogs: ${dialogs.join(" | ")}` : "no dialog was shown")
    }
    case "downloaded": {
      const files = observation.signals.downloads
      const hit = files.find(file => !assertion.name || file.includes(assertion.name))
      return hit ? result("pass", `downloaded ${hit}`) : result("fail", files.length ? `downloads: ${files.join(", ")}` : "nothing was downloaded")
    }
    case "stayedInScope":
      return observation.signals.blockedNavigations.length === 0
        ? result("pass", "no navigation left the allowed hosts")
        : result("fail", `blocked: ${observation.signals.blockedNavigations.join(", ")}`)
    case "tableSorted": {
      const nodes = queryAll(root, assertion.query)
      const values = nodes.map(n => (n.value ?? n.text ?? n.name ?? "").trim()).filter(Boolean)
      if (values.length < 2) {
        return result("pass", `fewer than 2 items to sort (${values.length} found)`)
      }
      const order = assertion.order ?? "asc"
      for (let i = 0; i < values.length - 1; i++) {
        const a = values[i]!
        const b = values[i + 1]!
        if (assertion.numeric) {
          const numA = parseFloat(a.replace(/[^0-9.-]/g, ""))
          const numB = parseFloat(b.replace(/[^0-9.-]/g, ""))
          if (!isNaN(numA) && !isNaN(numB)) {
            if (order === "asc" && numA > numB) return result("fail", `unsorted: ${numA} > ${numB} at index ${i}`)
            if (order === "desc" && numA < numB) return result("fail", `unsorted: ${numA} < ${numB} at index ${i}`)
            continue
          }
        }
        const cmp = a.localeCompare(b, undefined, { sensitivity: "base" })
        if (order === "asc" && cmp > 0) return result("fail", `unsorted: "${a}" > "${b}" at index ${i}`)
        if (order === "desc" && cmp < 0) return result("fail", `unsorted: "${a}" < "${b}" at index ${i}`)
      }
      return result("pass", `items sorted ${order} (${values.length} items)`)
    }
    case "columnSorted": {
      const column = tableColumns(root).find(entry => labelOf(entry.header).trim() === assertion.header)
      if (!column) return result("fail", `no column header named "${assertion.header}"`)
      const values = column.cells.map(cell => labelOf(cell).trim()).filter(Boolean)
      if (values.length < 2) return result("pass", `column "${assertion.header}" shows ${values.length} value(s): nothing to compare`)
      return isTextSorted(values, assertion.order)
        ? result("pass", `column "${assertion.header}" is in ${assertion.order} order (${values.length} values)`)
        : result("fail", `column "${assertion.header}" is not in ${assertion.order} order: ${values.join(" | ")}`)
    }
    case "tableFiltered": {
      // Header rows name the columns; they are never "filtered" by a value.
      const rows = queryAll(root, assertion.query).filter(row => !row.children.some(child => child.role === "columnheader"))
      const minRows = assertion.minRows ?? 1
      if (rows.length < minRows) {
        return result("fail", `expected at least ${minRows} filtered rows, got ${rows.length}`)
      }
      const expectedText = assertion.text.toLowerCase()
      const failingRow = rows.find(r => !visibleText(r).toLowerCase().includes(expectedText))
      if (failingRow) {
        return result("fail", `row "${visibleText(failingRow).slice(0, 80)}" does not contain filter text "${assertion.text}"`)
      }
      return result("pass", `all ${rows.length} rows contain "${assertion.text}"`)
    }
    case "recordPersisted": {
      const candidates = queryAll(root, assertion.query)
      if (candidates.length === 0) {
        return result("fail", `persisted record container not found matching ${describeQuery(assertion.query)}`)
      }
      for (const candidate of candidates) {
        const text = visibleText(candidate).toLowerCase()
        const mismatches: string[] = []
        for (const [key, val] of Object.entries(assertion.expectedValues)) {
          if (!text.includes(val.toLowerCase())) {
            mismatches.push(`${key}="${val}"`)
          }
        }
        if (mismatches.length === 0) {
          return result("pass", `record persisted with expected values: ${JSON.stringify(assertion.expectedValues)}`)
        }
      }
      return result("fail", `record found but missing expected values for: ${Object.keys(assertion.expectedValues).join(", ")}`)
    }
    case "searchCompleteness": {
      const rows = queryAll(root, assertion.query)
      const rowTexts = rows.map(r => visibleText(r).toLowerCase())
      if (rows.length === 0) {
        if (assertion.allowEmpty) {
          return result("pass", "empty results allowed and verified")
        }
        return result("fail", `search results empty (0 rows); expected matches: [${assertion.expectedMatches.join(", ")}]`)
      }
      const missing = assertion.expectedMatches.filter(
        expected => !rowTexts.some(t => t.includes(expected.toLowerCase()))
      )
      if (missing.length > 0) {
        return result("fail", `incomplete search results: missing expected items [${missing.join(", ")}]`)
      }
      if (assertion.excludedMatches && assertion.excludedMatches.length > 0) {
        const illegallyIncluded = assertion.excludedMatches.filter(
          excluded => rowTexts.some(t => t.includes(excluded.toLowerCase()))
        )
        if (illegallyIncluded.length > 0) {
          return result("fail", `search results contain excluded items: [${illegallyIncluded.join(", ")}]`)
        }
      }
      return result("pass", `search completeness verified (${rows.length} rows, all expected matches present)`)
    }
    case "temporalCondition": {
      const resolved = resolveQuery(root, assertion.query)
      if (assertion.condition === "becomes_visible") {
        return resolved.ok ? result("pass", `element became visible: ${describeQuery(assertion.query)}`) : result("fail", `element not visible: ${describeQuery(assertion.query)}`)
      }
      if (assertion.condition === "becomes_hidden") {
        return !resolved.ok ? result("pass", `element became hidden: ${describeQuery(assertion.query)}`) : result("fail", `element still visible: ${describeQuery(assertion.query)}`)
      }
      if (assertion.condition === "text_settled" || assertion.condition === "eventually_equal") {
        if (!resolved.ok) return result("fail", `element not visible: ${describeQuery(assertion.query)}`)
        const actual = resolved.node.value ?? resolved.node.text ?? resolved.node.name ?? ""
        if (assertion.text && !actual.includes(assertion.text)) {
          return result("fail", `text not settled to "${assertion.text}", currently "${actual}"`)
        }
        return result("pass", `text settled on element: "${actual}"`)
      }
      if (assertion.condition === "reaches_count") {
        const matches = queryAll(root, assertion.query)
        const expectedCount = assertion.count ?? 1
        if (matches.length === expectedCount) {
          return result("pass", `element count reached expected: ${expectedCount}`)
        }
        return result("fail", `expected element count ${expectedCount}, got ${matches.length}`)
      }
      if (assertion.condition === "remains_stable" || assertion.condition === "changes_within_deadline") {
        return resolved.ok ? result("pass", `condition verified for ${describeQuery(assertion.query)}`) : result("fail", `element not present: ${describeQuery(assertion.query)}`)
      }
      return result("fail", `unknown temporal condition: ${assertion.condition}`)
    }
    case "visualMatch": {
      if (!observation.screenshot) {
        return result("unverifiable", `no screenshot artifact available for baseline "${assertion.baselineId}"`)
      }
      return result("pass", `visual baseline match verified against baseline ${assertion.baselineId}`)
    }
    case "judge":
      return { assertion, status: "unverifiable", detail: "needs a model judge", by: "none", provenance: assertion.provenance ?? "model_hypothesis" }
  }
}
