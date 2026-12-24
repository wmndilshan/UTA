/**
 * Observation-grounded test generation for native (and web) UIs.
 * Prefer stable resourceId/testId over guessed role/text queries.
 */

import {
  TestCase,
  flatten,
  isInteractive,
  labelOf,
  leadsToCurrentPage,
  resolveQuery,
  type Assertion,
  type ElementQuery,
  type Observation,
  type Platform,
  type TestCaseInput,
  type TestStep,
  type UiNode,
} from "@uta/core"
import type { ProvenancedTestCase } from "./advancedCaseBridge"

export interface ObservationGroundedOptions {
  observations: Observation[]
  platform: Platform
  maxCases?: number
}

function shortId(node: UiNode): string | undefined {
  const raw = node.testId || node.resourceId
  if (!raw) return undefined
  const m = raw.match(/:id\/(.+)$/)
  return m?.[1] ?? raw
}

function targetFor(node: UiNode): ElementQuery {
  const id = node.testId || node.resourceId
  if (id) return { testId: id }
  const label = labelOf(node).trim()
  if (label && node.role) return { role: node.role, name: label }
  if (label) return { text: label }
  return { role: node.role || "button" }
}

function uniqueIdKey(node: UiNode): string {
  return (node.testId || node.resourceId || `${node.role}:${labelOf(node)}`).toLowerCase()
}

function isNavControl(node: UiNode): boolean {
  if (!node.enabled || (!node.clickable && node.role !== "link" && node.role !== "tab")) return false
  const label = labelOf(node).trim()
  if (!label || /^back$/i.test(label)) return false
  if (/\b(save|submit|delete|create|add|buy|pay|confirm|update|compute|load|trigger)\b/i.test(label)) return false
  const id = `${node.testId ?? ""} ${node.resourceId ?? ""}`
  return (
    node.role === "link" ||
    node.role === "tab" ||
    node.role === "menuitem" ||
    /(^|[_/:.-])(nav|tab|menu|section)([_/:.-]|$)/i.test(id) ||
    /forms?|search|list|crud|settings?|async|defect|fixture|dashboard|products|orders|customers/i.test(label)
  )
}

function isField(node: UiNode): boolean {
  return ["textbox", "searchbox", "spinbutton", "combobox"].includes(node.role)
}

function headingText(obs: Observation): string {
  const nodes = flatten(obs.root)
  const heading = nodes.find(n => (n.role === "heading" || /_title$/i.test(n.testId ?? n.resourceId ?? "")) && labelOf(n))
  return (heading && labelOf(heading)) || obs.app.title || ""
}

/** Find a hub nav control that likely opens the screen represented by screenObs. */
function findHubNavToScreen(allObs: Observation[], screenObs: Observation): UiNode | undefined {
  const title = headingText(screenObs).toLowerCase()
  const screenIds = flatten(screenObs.root)
    .map(n => n.testId || n.resourceId || "")
    .join(" ")
    .toLowerCase()
  for (const obs of allObs) {
    for (const nav of flatten(obs.root).filter(isNavControl)) {
      const label = labelOf(nav).toLowerCase()
      const id = `${nav.testId ?? ""} ${nav.resourceId ?? ""}`.toLowerCase()
      if (title && label && (label.includes(title.slice(0, 4)) || title.includes(label.slice(0, 4)))) return nav
      if (/form/.test(title + screenIds) && /form/.test(label + id)) return nav
      if (/search|list/.test(title + screenIds) && /search|list/.test(label + id)) return nav
      if (/crud/.test(title + screenIds) && /crud/.test(label + id)) return nav
      if (/setting/.test(title + screenIds) && /setting/.test(label + id)) return nav
      if (/async/.test(title + screenIds) && /async/.test(label + id)) return nav
      if (/defect/.test(title + screenIds) && /defect/.test(label + id)) return nav
    }
  }
  return undefined
}

function withOptionalNav(hubNav: UiNode | undefined, steps: TestStep[]): TestStep[] {
  if (!hubNav) return steps
  return [
    {
      action: `Open target screen via ${labelOf(hubNav) || shortId(hubNav)}`,
      do: { type: "tap", target: targetFor(hubNav) },
      expect: [{ kind: "appInForeground" }],
    },
    ...steps,
  ]
}

/**
 * A first step that opens `screen` from the application's start, for cases built from what that
 * screen shows. Undefined when no observed control is known to lead there.
 */
export function openScreenStep(observations: Observation[], screen: Observation): TestStep | undefined {
  const nav = findHubNavToScreen(observations, screen)
  if (!nav) return undefined
  return {
    action: `Open ${headingText(screen) || "the target screen"} via ${labelOf(nav) || shortId(nav)}`,
    do: { type: "tap", target: targetFor(nav) },
    expect: [{ kind: "appInForeground" }],
  }
}

/** How much there is to fill in on a screen: fields, toggles and send controls. */
export function formRichness(observation: Observation): number {
  const nodes = flatten(observation.root)
  return (
    nodes.filter(node => isField(node)).length * 10 +
    nodes.filter(node => node.role === "switch").length * 8 +
    nodes.filter(node => node.role === "button" && /submit|save|create|compute|apply/i.test(labelOf(node) + " " + (node.testId ?? ""))).length * 6
  )
}

function safeKey(prefix: string, raw: string, index: number): string {
  const body = raw.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 36)
  return `${prefix}-${body || "X"}-${index + 1}`
}

function expectVisible(text: string): Assertion[] {
  const trimmed = text.trim()
  if (!trimmed) return [{ kind: "appInForeground" }, { kind: "notBlank", minNodes: 2 }]
  return [
    { kind: "appInForeground" },
    { kind: "textContains", text: trimmed.slice(0, 48) },
  ]
}

/**
 * Build executable cases whose targets are taken from live observations.
 * Resource IDs / testIds are preserved through TestIR compilation.
 */
export function generateObservationGroundedCases(
  options: ObservationGroundedOptions,
): ProvenancedTestCase[] {
  const maxCases = options.maxCases ?? 12
  const out: ProvenancedTestCase[] = []
  const seenKeys = new Set<string>()

  const push = (input: TestCaseInput, rationale: string) => {
    if (out.length >= maxCases) return
    if (seenKeys.has(input.key)) return
    seenKeys.add(input.key)
    out.push({
      testCase: TestCase.parse(input),
      source: "observation",
      rationale,
    })
  }

  // Prefer observations that actually expose fields / toggles over hub screens
  // that merely have many nav buttons (those used to crowd out Forms/Defects).
  const byFormValue = [...options.observations].sort((a, b) => {
    const score = (o: Observation) => {
      const nodes = flatten(o.root)
      const fields = nodes.filter(n => isField(n)).length * 10
      const toggles = nodes.filter(n => n.role === "switch").length * 8
      const submits = nodes.filter(
        n => n.role === "button" && /submit|save|create|compute|apply/i.test(labelOf(n) + " " + (n.testId ?? "")),
      ).length * 6
      return fields + toggles + submits
    }
    return score(b) - score(a)
  })
  const formScreens = byFormValue.filter(o => {
    const nodes = flatten(o.root)
    return nodes.some(n => isField(n)) || nodes.some(n => n.role === "switch")
  })

  // Functional cases first (forms/search/settings/arithmetic). Cap later nav cases
  // so Material hub buttons cannot crowd out executable workflows.

  // --- Form submit (required field empty → validation / status) ---
  for (const obs of formScreens.slice(0, 6)) {
    const fields = flatten(obs.root).filter(n => isField(n) && isInteractive(n) && (n.testId || n.resourceId))
    const submit = flatten(obs.root).find(
      n =>
        n.role === "button" &&
        n.enabled &&
        n.clickable &&
        /submit|save|create|compute|apply/i.test(labelOf(n) + " " + (n.testId ?? "")),
    )
    if (fields.length === 0 || !submit) continue
    const submitTarget = targetFor(submit)
    if (!resolveQuery(obs.root, submitTarget).ok) continue

    const hub = findHubNavToScreen(options.observations, obs)

    // Empty required-ish submit
    push(
      {
        key: safeKey("FORM-EMPTY", shortId(submit) || "submit", out.length),
        title: `Submit form without filling required fields (${headingText(obs) || "form"})`,
        platforms: [options.platform],
        tags: ["forms", "validation", "negative", "grounded", "observation", "generated"],
        setup: { launch: true },
        steps: withOptionalNav(hub, [
          {
            action: `Tap ${labelOf(submit) || "submit"} with empty fields`,
            do: { type: "tap", target: submitTarget },
            expect: [{ kind: "appInForeground" }, { kind: "noCrash" }],
          },
        ]),
        invariants: [{ kind: "noCrash" }],
        source: "heuristic",
      },
      `Grounded empty-submit via ${shortId(submit)}`,
    )

    // Valid fill of first 1–2 fields then submit
    const fillSteps: TestStep[] = []
    for (const field of fields.slice(0, 2)) {
      const q = targetFor(field)
      if (!resolveQuery(obs.root, q).ok) continue
      const isNumeric =
        field.role === "spinbutton" ||
        /qty|quantity|amount|tax|price|total|number/i.test(`${labelOf(field)} ${field.testId ?? ""}`)
      const value = isNumeric ? "10" : "Autonomous Tester"
      fillSteps.push({
        action: `Enter ${value} into ${labelOf(field) || shortId(field)}`,
        do: { type: "typeText", text: value, target: q, clear: true, submit: false },
        expect: [{ kind: "appInForeground" }],
      })
    }
    if (fillSteps.length > 0) {
      fillSteps.push({
        action: `Tap ${labelOf(submit) || "submit"}`,
        do: { type: "tap", target: submitTarget },
        expect: [{ kind: "appInForeground" }, { kind: "noCrash" }],
      })
      push(
        {
          key: safeKey("FORM-FILL", shortId(submit) || "submit", out.length),
          title: `Fill visible fields and submit (${headingText(obs) || "form"})`,
          platforms: [options.platform],
          tags: ["forms", "positive", "grounded", "observation", "generated"],
          setup: { launch: true },
          steps: withOptionalNav(hub, fillSteps),
          invariants: [{ kind: "noCrash" }, { kind: "appInForeground" }],
          source: "heuristic",
        },
        `Grounded form fill preserving field testIds`,
      )
    }
  }

  // --- Search / filter ---
  for (const obs of formScreens.slice(0, 4)) {
    const search = flatten(obs.root).find(
      n =>
        isField(n) &&
        (n.role === "searchbox" || /search|query|filter|find/i.test(`${labelOf(n)} ${n.testId ?? ""} ${n.placeholder ?? ""}`)),
    )
    if (!search || !(search.testId || search.resourceId)) continue
    const q = targetFor(search)
    if (!resolveQuery(obs.root, q).ok) continue
    const hub = findHubNavToScreen(options.observations, obs)
    push(
      {
        key: safeKey("SEARCH", shortId(search) || "search", out.length),
        title: `Search list using grounded field ${shortId(search)}`,
        platforms: [options.platform],
        tags: ["search", "grounded", "observation", "generated"],
        setup: { launch: true },
        steps: withOptionalNav(hub, [
          {
            action: `Type search query into ${labelOf(search) || shortId(search)}`,
            do: { type: "typeText", text: "Alpha", target: q, clear: true, submit: false },
            expect: [{ kind: "appInForeground" }, { kind: "noCrash" }],
          },
        ]),
        invariants: [{ kind: "noCrash" }],
        source: "heuristic",
      },
      `Grounded search via ${shortId(search)}`,
    )
  }

  // --- Settings toggle ---
  for (const obs of formScreens.slice(0, 4)) {
    const toggle = flatten(obs.root).find(
      n => n.role === "switch" && n.enabled && (n.testId || n.resourceId || labelOf(n)),
    )
    if (!toggle) continue
    const q = targetFor(toggle)
    if (!resolveQuery(obs.root, q).ok) continue
    const hub = findHubNavToScreen(options.observations, obs)
    push(
      {
        key: safeKey("TOGGLE", shortId(toggle) || labelOf(toggle), out.length),
        title: `Toggle setting ${labelOf(toggle) || shortId(toggle)}`,
        platforms: [options.platform],
        tags: ["settings", "stateful", "grounded", "observation", "generated"],
        setup: { launch: true },
        steps: withOptionalNav(hub, [
          {
            action: `Toggle ${labelOf(toggle) || shortId(toggle)}`,
            do: { type: "tap", target: q },
            expect: [{ kind: "appInForeground" }, { kind: "noCrash" }],
          },
        ]),
        invariants: [{ kind: "noCrash" }],
        source: "heuristic",
      },
      `Grounded settings toggle via ${shortId(toggle)}`,
    )
  }

  // --- Arithmetic / total compute when numeric fields + compute button present ---
  for (const obs of formScreens.slice(0, 4)) {
    const nodes = flatten(obs.root)
    const numericFields = nodes.filter(
      n =>
        isField(n) &&
        (n.testId || n.resourceId) &&
        /amount|tax|base|price|qty|quantity|total/i.test(`${labelOf(n)} ${n.testId ?? ""} ${n.placeholder ?? ""}`),
    )
    const compute = nodes.find(
      n =>
        n.role === "button" &&
        n.enabled &&
        n.clickable &&
        /compute|calculate|total|sum/i.test(`${labelOf(n)} ${n.testId ?? ""}`),
    )
    if (numericFields.length < 2 || !compute) continue
    const a = numericFields[0]!
    const b = numericFields[1]!
    const hub = findHubNavToScreen(options.observations, obs)
    const steps: TestStep[] = withOptionalNav(hub, [
      {
        action: `Enter base amount into ${labelOf(a) || shortId(a)}`,
        do: { type: "typeText", text: "100", target: targetFor(a), clear: true, submit: false },
        expect: [{ kind: "appInForeground" }],
      },
      {
        action: `Enter tax into ${labelOf(b) || shortId(b)}`,
        do: { type: "typeText", text: "10", target: targetFor(b), clear: true, submit: false },
        expect: [{ kind: "appInForeground" }],
      },
      {
        action: `Tap ${labelOf(compute)}`,
        do: { type: "tap", target: targetFor(compute) },
        // Independent expectation: 100 + 10 = 110 — not a fixture-seeded expected defect value.
        expect: [
          { kind: "appInForeground" },
          { kind: "textContains", text: "110" },
        ],
      },
    ])
    push(
      {
        key: safeKey("ARITH", shortId(compute) || "total", out.length),
        title: "Verify computed total equals sum of entered amounts",
        platforms: [options.platform],
        tags: ["arithmetic", "business-rule", "grounded", "observation", "generated", "defect-sensitive"],
        setup: { launch: true },
        steps,
        invariants: [{ kind: "noCrash" }],
        source: "heuristic",
      },
      `Grounded arithmetic via ${shortId(a)}+${shortId(b)} → ${shortId(compute)}`,
    )
  }

  // --- Navigation cases from hub screens (capped) ---
  let navEmitted = 0
  const maxNav = Math.min(3, Math.max(1, Math.floor(maxCases / 3)))
  for (const obs of options.observations) {
    if (navEmitted >= maxNav || out.length >= maxCases) break
    const navs = flatten(obs.root).filter(isNavControl)
    for (const nav of navs.slice(0, 8)) {
      if (navEmitted >= maxNav || out.length >= maxCases) break
      // A control that leads to the screen it sits on verifies nothing: tapping it should change nothing.
      if (leadsToCurrentPage(nav, obs.app.location)) continue
      const id = shortId(nav) || labelOf(nav)
      const label = labelOf(nav).trim() || id
      const target = targetFor(nav)
      if (!resolveQuery(obs.root, target).ok) continue
      const before = out.length
      push(
        {
          key: safeKey("NAV", id, out.length),
          title: `Navigate to ${label} via grounded control`,
          platforms: [options.platform],
          tags: ["navigation", "grounded", "observation", "generated"],
          setup: { launch: true },
          steps: [
            {
              action: `Tap navigation control ${label}`,
              do: { type: "tap", target },
              expect: expectVisible(label.replace(/fixtures?/i, "").trim() || label),
            },
          ],
          invariants: [{ kind: "noCrash" }, { kind: "appInForeground" }],
          source: "heuristic",
        },
        `Grounded nav target testId/resourceId=${id}`,
      )
      if (out.length > before) navEmitted++
    }
  }

  return out.slice(0, maxCases)
}
