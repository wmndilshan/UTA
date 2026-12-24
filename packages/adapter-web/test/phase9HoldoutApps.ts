/**
 * Holdout-app exploration steps for the Phase 9 benchmark. Shared by the deterministic
 * smoke suite (which asserts every seeded defect is found) and the ground-truth
 * benchmark (which scores them), so both always exercise exactly the same steps.
 */
import { readFileSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { fileURLToPath } from "node:url"
import { expect } from "vitest"
import { AppTarget, type Observation, type UiNode, flatten, visibleText } from "@uta/core"
import { detectDefectsInTransition, type DiscoveredDefect } from "../../control-plane/src"
import { WebDriver } from "../src/WebDriver"

export class InMemoryArtifactStore {
  readonly items = new Map<string, Buffer>()
  async put(name: string, data: Buffer, kind: any) {
    this.items.set(name, data)
    return { id: name, kind, path: `/tmp/${name}` }
  }
  pathFor(name: string) { return `/tmp/${name}` }
}

export function getTarget(obs: Observation, query: { testId?: string; role?: string; name?: string; text?: string; placeholder?: string }) {
  const nodes = flatten(obs.root)
  let found: UiNode | undefined

  if (query.testId) {
    found = nodes.find(n => n.testId === query.testId)
  }
  if (!found && query.name) {
    found = nodes.find(n => (n.name && n.name.includes(query.name!)) || (n.placeholder && n.placeholder.includes(query.name!)) || n.id === query.name)
  }
  if (!found && query.role) {
    found = nodes.find(n => n.role === query.role && (!query.text || (n.text && n.text.includes(query.text!)) || (n.name && n.name.includes(query.text!))))
  }
  if (!found && query.text) {
    found = nodes.find(n => (n.text && n.text.includes(query.text!)) || (n.name && n.name.includes(query.text!)))
  }
  if (!found && query.placeholder) {
    found = nodes.find(n => n.placeholder && n.placeholder.includes(query.placeholder!))
  }

  if (!found) {
    throw new Error(`Target not found in snapshot ${obs.snapshotId}: ${JSON.stringify(query)}`)
  }

  return { snapshotId: obs.snapshotId, elementId: found.id }
}

/** Serves the holdout fixtures, including the corrected variant behind /healthy. */
export async function startPhase9HoldoutServer(): Promise<{ server: Server; baseUrl: string }> {
  const fixturesDir = fileURLToPath(new URL("../../../fixtures/web/", import.meta.url))
  const complexHtml = readFileSync(`${fixturesDir}/complex-app.html`, "utf-8")
  const dashboardHtml = readFileSync(`${fixturesDir}/dashboard-app.html`, "utf-8")
  const bookingHtml = readFileSync(`${fixturesDir}/booking-app.html`, "utf-8")

  const server = createServer((req, res) => {
    const url = req.url || "/"

    if (url.startsWith("/inventory")) {
      res.writeHead(200, { "Content-Type": "text/html" })
      res.end(complexHtml)
    } else if (url.startsWith("/dashboard")) {
      res.writeHead(200, { "Content-Type": "text/html" })
      res.end(dashboardHtml)
    } else if (url.startsWith("/booking")) {
      res.writeHead(200, { "Content-Type": "text/html" })
      res.end(bookingHtml)
    } else if (url.startsWith("/healthy")) {
      // Corrected healthy control
      const healthyHtml = complexHtml.replace(
        'window.location.search).get("corrected") === "true"',
        'true /* healthy override */',
      )
      res.writeHead(200, { "Content-Type": "text/html" })
      res.end(healthyHtml)
    } else {
      res.writeHead(404)
      res.end("Not Found")
    }
  })

  let baseUrl = ""
  await new Promise<void>(res => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number }
      baseUrl = `http://127.0.0.1:${addr.port}`
      res()
    })
  })
  return { server, baseUrl }
}

export async function exploreEnterpriseInventoryPortal(baseUrl: string): Promise<DiscoveredDefect[]> {
  const discovered: DiscoveredDefect[] = []
  const artifacts = new InMemoryArtifactStore()
  const target = AppTarget.parse({ platform: "web", browser: "chromium", baseUrl: `${baseUrl}/inventory`, headless: true })
  const driver = new WebDriver(target as any, artifacts as any)
  await driver.start()
  await driver.perform({ type: "navigate", url: `${baseUrl}/inventory` })

  try {
    // 1. Healthy Control Action: Add valid product
    let obs = await driver.observe()
    const nameTarget = getTarget(obs, { name: "prod-name" })
    await driver.perform({ type: "typeText", text: "Pro Gamma Monitor", target: nameTarget, clear: true, submit: false })

    obs = await driver.observe()
    const priceTarget = getTarget(obs, { role: "spinbutton", name: "prod-price" })
    await driver.perform({ type: "typeText", text: "350.00", target: priceTarget, clear: true, submit: false })

    obs = await driver.observe()
    const catTarget = getTarget(obs, { name: "prod-category" })
    await driver.perform({ type: "selectOption", option: "Electronics", target: catTarget })

    obs = await driver.observe()
    const emailTarget = getTarget(obs, { name: "prod-email" })
    await driver.perform({ type: "typeText", text: "supplier@acme.com", target: emailTarget, clear: true, submit: false })

    obs = await driver.observe()
    const submitTarget = getTarget(obs, { name: "Save Product" })
    await driver.perform({ type: "tap", target: submitTarget })

    const postSaveObs = await driver.observe()
    // Healthy control passed: product saved and table updated
    expect(visibleText(postSaveObs.root)).toContain("Pro Gamma Monitor")

    // 2. Defect 1: Dead No-op button on "Export CSV"
    obs = await driver.observe()
    const exportTarget = getTarget(obs, { name: "Export CSV" })
    const exportAction = { type: "tap" as const, target: exportTarget }
    await driver.perform(exportAction)
    const postExportObs = await driver.observe()

    const noopDefects = detectDefectsInTransition({
      action: exportAction,
      preObs: obs,
      postObs: postExportObs,
    })
    expect(noopDefects.some(d => d.kind === "noop_button")).toBe(true)
    discovered.push(...noopDefects.filter(d => d.kind === "noop_button"))

    // 3. Defect 2: Boundary validation bypass on negative price
    obs = await driver.observe()
    const negPriceTarget = getTarget(obs, { role: "spinbutton", name: "prod-price" })
    await driver.perform({ type: "typeText", text: "-15.00", target: negPriceTarget, clear: true, submit: false })

    obs = await driver.observe()
    const negSubmitTarget = getTarget(obs, { name: "Save Product" })
    const submitAction = { type: "tap" as const, target: negSubmitTarget }
    await driver.perform(submitAction)
    const postNegObs = await driver.observe()

    const boundaryDefects = detectDefectsInTransition({
      action: submitAction,
      preObs: obs,
      postObs: postNegObs,
      submittedBoundary: { field: "price", value: -15.00, rule: "must be positive" },
    })
    expect(boundaryDefects.some(d => d.kind === "boundary_validation_bypass")).toBe(true)
    discovered.push(...boundaryDefects.filter(d => d.kind === "boundary_validation_bypass"))

    // 4. Defect 3: Filter leak inaccuracy (Books leaked into Electronics filter)
    obs = await driver.observe()
    const filterCatTarget = getTarget(obs, { name: "filter-category" })
    const filterAction = { type: "selectOption" as const, option: "Electronics", target: filterCatTarget }
    await driver.perform(filterAction)
    const postFilterObs = await driver.observe()

    const filterDefects = detectDefectsInTransition({
      action: filterAction,
      preObs: obs,
      postObs: postFilterObs,
      expectedOutcome: "filter",
      expectedCategory: "Electronics",
    })
    expect(filterDefects.some(d => d.kind === "filter_inaccuracy")).toBe(true)
    discovered.push(...filterDefects.filter(d => d.kind === "filter_inaccuracy"))
    return discovered
  } finally {
    await driver.stop()
  }
}

export async function exploreSaasTeamManagement(baseUrl: string): Promise<DiscoveredDefect[]> {
  const discovered: DiscoveredDefect[] = []
  const artifacts = new InMemoryArtifactStore()
  const target = AppTarget.parse({ platform: "web", browser: "chromium", baseUrl: `${baseUrl}/dashboard`, headless: true })
  const driver = new WebDriver(target as any, artifacts as any)
  await driver.start()
  await driver.perform({ type: "navigate", url: `${baseUrl}/dashboard` })

  try {
    // 1. Healthy Control Action: Filter by role "Manager"
    let obs = await driver.observe()
    const roleFilterTarget = getTarget(obs, { testId: "role-filter" })
    await driver.perform({ type: "selectOption", option: "Manager", target: roleFilterTarget })
    const postRoleObs = await driver.observe()
    expect(visibleText(postRoleObs.root)).toContain("Charlie Chaplin")

    // Restore filter to All Roles
    const resetFilterTarget = getTarget(postRoleObs, { testId: "role-filter" })
    await driver.perform({ type: "selectOption", option: "All Roles", target: resetFilterTarget })
    const postResetObs = await driver.observe()
    expect(visibleText(postResetObs.root)).toContain("Alice Adams")

    // 2. Defect 4: Dead No-op button on "Download Audit Log"
    obs = postResetObs
    const auditTarget = getTarget(obs, { testId: "btn-audit-log" })
    const auditAction = { type: "tap" as const, target: auditTarget }
    await driver.perform(auditAction)
    const postAuditObs = await driver.observe()

    const auditDefects = detectDefectsInTransition({
      action: auditAction,
      preObs: obs,
      postObs: postAuditObs,
    })
    expect(auditDefects.some(d => d.kind === "noop_button")).toBe(true)
    discovered.push(...auditDefects.filter(d => d.kind === "noop_button"))

    // 3. Defect 5: Case sensitivity search glitch (Uppercase "ADMIN" returns 0)
    obs = await driver.observe()
    const searchTarget = getTarget(obs, { testId: "search-input" })
    const searchAction = { type: "typeText" as const, text: "ADMIN", target: searchTarget, clear: true, submit: false }
    await driver.perform(searchAction)
    const postSearchObs = await driver.observe()

    const searchDefects = detectDefectsInTransition({
      action: searchAction,
      preObs: obs,
      postObs: postSearchObs,
      expectedOutcome: "filter",
      expectedFilterTerm: "ADMIN",
    })
    expect(searchDefects.some(d => d.kind === "filter_inaccuracy")).toBe(true)
    discovered.push(...searchDefects.filter(d => d.kind === "filter_inaccuracy"))

    // Clear search
    await driver.perform({ type: "typeText", text: "", target: searchTarget, clear: true, submit: false })

    // 4. Defect 6: Lexicographical currency sorting glitch on Annual Revenue
    obs = await driver.observe()
    const revHeaderTarget = getTarget(obs, { testId: "th-revenue" })
    const sortAction = { type: "tap" as const, target: revHeaderTarget }
    await driver.perform(sortAction)
    const postSortObs = await driver.observe()

    const sortDefects = detectDefectsInTransition({
      action: sortAction,
      preObs: obs,
      postObs: postSortObs,
      expectedOutcome: "sort",
      sortColumn: "Annual Revenue",
      sortOrder: "desc",
    })
    expect(sortDefects.some(d => d.kind === "sorting_inaccuracy")).toBe(true)
    discovered.push(...sortDefects.filter(d => d.kind === "sorting_inaccuracy"))
    return discovered
  } finally {
    await driver.stop()
  }
}

export async function exploreGlobalAirwaysBooking(baseUrl: string): Promise<DiscoveredDefect[]> {
  const discovered: DiscoveredDefect[] = []
  const artifacts = new InMemoryArtifactStore()
  const target = AppTarget.parse({ platform: "web", browser: "chromium", baseUrl: `${baseUrl}/booking`, headless: true })
  const driver = new WebDriver(target as any, artifacts as any)
  await driver.start()
  await driver.perform({ type: "navigate", url: `${baseUrl}/booking` })

  try {
    // 1. Defect 7: Dead No-op Promo button
    let obs = await driver.observe()
    const promoTarget = getTarget(obs, { testId: "btn-apply-promo" })
    const promoAction = { type: "tap" as const, target: promoTarget }
    await driver.perform(promoAction)
    const postPromoObs = await driver.observe()

    const promoDefects = detectDefectsInTransition({
      action: promoAction,
      preObs: obs,
      postObs: postPromoObs,
    })
    expect(promoDefects.some(d => d.kind === "noop_button")).toBe(true)
    discovered.push(...promoDefects.filter(d => d.kind === "noop_button"))

    // 2. Defect 8: Chronological date validation bypass (Return date < Departure date)
    obs = await driver.observe()
    const depTarget = getTarget(obs, { testId: "departure-date" })
    await driver.perform({ type: "typeText", text: "2026-12-20", target: depTarget, clear: true, submit: false })

    obs = await driver.observe()
    const retTarget = getTarget(obs, { testId: "return-date" })
    await driver.perform({ type: "typeText", text: "2026-12-10", target: retTarget, clear: true, submit: false }) // Earlier!

    obs = await driver.observe()
    const step2BtnTarget = getTarget(obs, { testId: "btn-to-step-2" })
    const advanceAction = { type: "tap" as const, target: step2BtnTarget }
    await driver.perform(advanceAction)
    const postStep2Obs = await driver.observe()

    const dateDefects = detectDefectsInTransition({
      action: advanceAction,
      preObs: obs,
      postObs: postStep2Obs,
      datePair: { departure: "2026-12-20", returnDate: "2026-12-10" },
    })
    expect(dateDefects.some(d => d.kind === "boundary_validation_bypass")).toBe(true)
    discovered.push(...dateDefects.filter(d => d.kind === "boundary_validation_bypass"))

    // 3. Defect 9: Multi-step Review persistence drop (Email dropped in step 3 review)
    obs = await driver.observe()
    const passNameTarget = getTarget(obs, { testId: "passenger-name" })
    await driver.perform({ type: "typeText", text: "Jane Doe", target: passNameTarget, clear: true, submit: false })

    obs = await driver.observe()
    const passEmailTarget = getTarget(obs, { testId: "passenger-email" })
    await driver.perform({ type: "typeText", text: "jane.doe@company.internal", target: passEmailTarget, clear: true, submit: false })

    obs = await driver.observe()
    const passPortTarget = getTarget(obs, { testId: "passenger-passport" })
    await driver.perform({ type: "typeText", text: "P992817", target: passPortTarget, clear: true, submit: false })

    obs = await driver.observe()
    const step3BtnTarget = getTarget(obs, { testId: "btn-to-step-3" })
    const toStep3Action = { type: "tap" as const, target: step3BtnTarget }
    await driver.perform(toStep3Action)
    const postStep3Obs = await driver.observe()

    const persistDefects = detectDefectsInTransition({
      action: toStep3Action,
      preObs: obs,
      postObs: postStep3Obs,
      expectedOutcome: "persistence",
      expectedRecordValues: { email: "jane.doe@company.internal" },
    })
    expect(persistDefects.some(d => d.kind === "persistence_failure")).toBe(true)
    discovered.push(...persistDefects.filter(d => d.kind === "persistence_failure"))
    return discovered
  } finally {
    await driver.stop()
  }
}

/** The healthy control must yield no defects at all. */
export async function exploreHealthyControl(baseUrl: string): Promise<DiscoveredDefect[]> {
  const artifacts = new InMemoryArtifactStore()
  const target = AppTarget.parse({ platform: "web", browser: "chromium", baseUrl: `${baseUrl}/healthy`, headless: true })
  const driver = new WebDriver(target as any, artifacts as any)
  await driver.start()
  await driver.perform({ type: "navigate", url: `${baseUrl}/healthy` })

  try {
    // Execute standard actions on healthy application
    const obs = await driver.observe()
    const searchTarget = getTarget(obs, { placeholder: "Search catalog" })
    await driver.perform({ type: "typeText", text: "Headphones", target: searchTarget, clear: true, submit: false })

    const postSearchObs = await driver.observe()
    const filterDefects = detectDefectsInTransition({
      action: { type: "typeText", text: "Headphones", target: searchTarget, clear: true, submit: false },
      preObs: obs,
      postObs: postSearchObs,
      expectedOutcome: "filter",
      expectedFilterTerm: "Headphones",
    })
    // Must be ZERO defects on healthy control
    expect(filterDefects.length).toBe(0)
    return filterDefects
  } finally {
    await driver.stop()
  }
}
