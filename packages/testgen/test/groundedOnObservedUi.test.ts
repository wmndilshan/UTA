import { describe, expect, it } from "vitest"
import { type FeatureCategory, type FeatureDiscoveryResult } from "../src/featureDiscovery"
import { findSubmitButton, generateBusinessWorkflows, observedForm, observedSearchTerms } from "../src/workflowGenerator"
import { TestDataGenerator } from "../src/testDataGenerator"
import { assertionToPlaywrightCode, exportToPlaywrightScript } from "../src/playwrightExporter"
import { Assertion, TestCase } from "@uta/core"
import type { TestStep, UiNode } from "@uta/core"

/**
 * The templates must be grounded on the live screen. A real benchmark run generated, against a
 * tool-lending application, a search for "Laptop" and a submit of a "Save" button that does not
 * exist: 8 of 12 cases could not run, and the one that did failed on its own invented keyword.
 */

const discovery = (categories: FeatureCategory[]): FeatureDiscoveryResult => ({
  features: categories.map((category, index) => ({
    id: `feat-${index}`,
    name: category,
    category,
    screen: "Tools",
    confidence: 0.9,
    verified: true,
    provenance: "observed",
    elementIds: [],
    description: category,
  })),
  objectives: [],
  coverage: {
    totalFeatures: categories.length,
    featuresByCategory: { auth: 0, crud: 0, search_filter: 0, pagination: 0, forms: 0, tables: 0, dialogs: 0, settings: 0, file_transfer: 0, navigation: 0 },
    objectivesByCategory: { positive: 0, negative: 0, boundary: 0, state_transition: 0, recovery: 0 },
  },
})

const field = (id: string, role: string, name: string, required = false): UiNode => ({ id, role, name, required, enabled: true, children: [] })
const row = (name: string, id: string): UiNode => ({
  id,
  role: "row",
  enabled: true,
  children: [{ id: `${id}-name`, role: "cell", name, text: name, enabled: true, children: [] }, field(`${id}-qty`, "cell", "3")],
})

/** The Tools screen of the benchmark application, as its accessibility tree presents it. */
function toolsScreen(): UiNode {
  return {
    id: "doc",
    role: "document",
    enabled: true,
    children: [
      { id: "f", role: "form", enabled: true, children: [field("n", "textbox", "Tool name", true), field("c", "spinbutton", "Replacement cost", true), { id: "add", role: "button", name: "Add tool", enabled: true, children: [] }] },
      { id: "s", role: "searchbox", name: "Search tools", enabled: true, children: [] },
      { id: "t", role: "table", enabled: true, children: [row("Spirit level", "r1"), row("Digital caliper", "r2"), row("Claw hammer", "r3")] },
    ],
  }
}

const textOf = (step: { do?: unknown }) => (step.do as { text?: string } | undefined)?.text
const targetOf = (step: { do?: unknown }) => (step.do as { target?: Record<string, string> } | undefined)?.target

describe("workflow templates grounded on the live screen", () => {
  it("finds the form's send control and the search terms among the rows", () => {
    const screen = toolsScreen()
    expect(observedForm(screen)?.children.map(node => node.id)).toEqual(["n", "c", "add"])
    expect(findSubmitButton(observedForm(screen)!)?.name).toBe("Add tool")
    expect(observedSearchTerms(screen)).toEqual({ keyword: "Spirit level", excluded: "Digital caliper" })
  })

  it("prefers a control labelled like a submit button when a form has several", () => {
    const form: UiNode = {
      id: "f", role: "form", enabled: true,
      children: [field("q", "textbox", "Note"), { id: "x", role: "button", name: "Cancel", enabled: true, children: [] }, { id: "y", role: "button", name: "Create note", enabled: true, children: [] }],
    }
    expect(findSubmitButton(form)?.name).toBe("Create note")
  })

  it("yields no send control for a form whose buttons cannot be told apart", () => {
    const form: UiNode = {
      id: "f", role: "form", enabled: true,
      children: [field("q", "textbox", "Note"), { id: "x", role: "button", name: "Reset", enabled: true, children: [] }, { id: "y", role: "button", name: "Preview", enabled: true, children: [] }],
    }
    expect(findSubmitButton(form)).toBeUndefined()
  })

  it("creates a record through the form the screen shows, with its own fields and send control", () => {
    const suite = generateBusinessWorkflows(discovery(["crud", "forms", "search_filter", "tables"]), { platform: "web", rootNode: toolsScreen() })
    const create = suite.crudCases.find(testCase => testCase.key === "CRUD-01-CREATE-VERIFY")
    expect(create).toBeDefined()
    const fills = create!.steps.slice(0, -1)
    expect(fills.map(targetOf)).toEqual([{ role: "textbox", name: "Tool name" }, { role: "spinbutton", name: "Replacement cost" }])
    expect(fills.every(step => Boolean(textOf(step)))).toBe(true)
    expect(targetOf(create!.steps[create!.steps.length - 1]!)).toEqual({ role: "button", name: "Add tool" })
    expect(create!.steps[create!.steps.length - 1]!.action).toBe('Tap "Add tool" to submit')
  })

  it("makes no create case when the live form has no identifiable send control", () => {
    const screen: UiNode = {
      id: "doc", role: "document", enabled: true,
      children: [{ id: "f", role: "form", enabled: true, children: [field("q", "textbox", "Note"), { id: "x", role: "button", name: "Reset", enabled: true, children: [] }, { id: "y", role: "button", name: "Preview", enabled: true, children: [] }] }],
    }
    const suite = generateBusinessWorkflows(discovery(["crud", "forms"]), { platform: "web", rootNode: screen })
    expect(suite.crudCases).toEqual([])
  })

  it("searches for a term the screen shows and expects another one to be filtered out", () => {
    const suite = generateBusinessWorkflows(discovery(["crud", "forms", "search_filter", "tables"]), { platform: "web", rootNode: toolsScreen() })
    const search = suite.searchFilterCases.find(testCase => testCase.key === "SEARCH-01-KEYWORD")
    expect(search).toBeDefined()
    const [type, clear] = search!.steps as [TestStep, TestStep]
    expect(textOf(type)).toBe("Spirit level")
    expect(type!.expect).toEqual([
      expect.objectContaining({ kind: "searchCompleteness", expectedMatches: ["Spirit level"], excludedMatches: ["Digital caliper"] }),
    ])
    expect(textOf(clear)).toBe("")
  })

  it("makes no search case when the live screen shows fewer than two distinct rows", () => {
    // There is nothing observed to look for, so nothing is invented to look for.
    const searchbox = toolsScreen().children[1]!
    const sparse: UiNode = { ...toolsScreen(), children: [searchbox, { id: "one", role: "text", name: "No tools yet", enabled: true, children: [] }] }
    const suite = generateBusinessWorkflows(discovery(["search_filter", "tables"]), { platform: "web", rootNode: sparse })
    expect(suite.searchFilterCases).toEqual([])
  })
})

describe("test data for the observed fields", () => {
  it("gives a count a whole number, because a decimal is not a valid value for it", () => {
    // A real benchmark run typed "289.99" into a Quantity field; the application rightly refused.
    const data = new TestDataGenerator(42)
    for (const name of ["Quantity", "Stock", "Age", "Number of guests", "How many tickets"]) {
      expect(data.valueForField(name, "number"), name).toMatch(/^\d+$/)
    }
    expect(data.valueForField("Replacement cost", "number")).toMatch(/^\d+\.\d+$/)
    expect(data.valueForField("Quantity", "number", "invalid")).toMatch(/^-\d+$/)
  })
})

describe("exporting a column-order check", () => {
  it("finds the header by its visible text and checks the stated order", () => {
    // The header's accessible name may come from a sort control inside it, so the exported
    // locator must not rely on the name; a real replay failed on a healthy table otherwise.
    const ascending = assertionToPlaywrightCode(Assertion.parse({ kind: "columnSorted", header: "Name ↑", order: "asc" })).join("\n")
    expect(ascending).toContain(".filter({ hasText: /^\\s*Name ↑\\s*$/ })")
    expect(ascending).toContain("i === 0 || -1 * compare(values[i - 1], value) >= 0")
    expect(ascending).not.toContain("Unmapped assertion")
    const descending = assertionToPlaywrightCode(Assertion.parse({ kind: "columnSorted", header: "Late fee (2)", order: "desc" })).join("\n")
    expect(descending).toContain("i === 0 || 1 * compare(values[i - 1], value) >= 0")
    expect(descending).toContain("/^\\s*Late fee \\(2\\)\\s*$/")
  })

  it("lets a replay name another address for the application", () => {
    const script = exportToPlaywrightScript(TestCase.parse({
      key: "REG-1", title: "Regression", platforms: ["web"], steps: [{ action: "Open", do: { type: "navigate", url: "http://127.0.0.1:4000/" }, expect: [{ kind: "appInForeground" }] }],
    }), { baseUrl: "http://127.0.0.1:4000" })
    expect(script).toContain("await page.goto(process.env.AUT_BASE_URL ?? 'http://127.0.0.1:4000');")
  })
})
