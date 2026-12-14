import { describe, expect, it } from "vitest"
import { TestCase, type TestCaseInput } from "@uta/core"
import { compileCase } from "@uta/testgen"
import { runCase } from "../src"
import { ListDriver } from "./listDriver"

const coverage = (limit: number): TestCaseInput => ({
  key: "LIST-1",
  title: "Every offer opens its details",
  setup: { launch: false },
  steps: [
    { action: 'Wait for "Card Promotions"' },
    {
      action: "Check each offer",
      forEach: { items: { role: "button", name: "View More" }, limit, loadMore: { role: "button", name: "Load More" } },
      steps: [
        { action: "Open the item", expect: [{ kind: "textContains", text: "Merchant" }], evidence: "dialog" },
        { action: "Close the popup" },
      ],
    },
  ],
})

const run = (driver: ListDriver, input: TestCaseInput) =>
  runCase({ ir: compileCase(TestCase.parse(input)), driver, appId: "list", screenshots: false, verifyTimeoutMs: 300 })

describe("list coverage (forEach)", () => {
  it("expands one reported step per item, reveals pages as needed, and attaches evidence", async () => {
    const driver = new ListDriver(7, 3)
    const report = await run(driver, coverage(5))
    expect(report.status).toBe("passed")
    expect(report.steps).toHaveLength(1 + 5 * 2)
    expect(report.steps[1]!.description).toBe("[item 1/5] Open the item")
    const opens = report.steps.filter(step => step.description.endsWith("Open the item"))
    expect(opens.map(step => step.evidence?.text.includes(`Shop ${opens.indexOf(step) + 1}`))).toEqual([true, true, true, true, true])
    // Item 4 is on the second page: recovery tapped "Load More" once, and only once.
    expect(opens[3]!.recoveries).toEqual(["revealed more items via role=button name=\"Load More\""])
    expect(driver.performed.filter(action => action.type === "tap").length).toBe(5 + 1)
  })

  it("reports a broken item and keeps checking the rest", async () => {
    const report = await run(new ListDriver(4, 4, { brokenItem: 2 }), coverage(4))
    const opens = report.steps.filter(step => step.description.endsWith("Open the item"))
    expect(opens.map(step => step.status)).toEqual(["passed", "failed", "passed", "passed"])
    expect(report.status).toBe("failed")
  })

  it("closes a notice that covers the page during a wait, and records it", async () => {
    const report = await run(new ListDriver(2, 2, { noticeAfterObservations: 1 }), coverage(1))
    expect(report.status).toBe("passed")
    expect(report.steps[0]!.recoveries[0]).toMatch(/closed a covering pop-up \(closed overlay via Close popup\) because the expected content was hidden/)
  })

  it("never auto-closes the dialog a tap just opened", async () => {
    // Expectation that the dialog cannot meet: recovery must not close it to "help".
    const input = coverage(1)
    const each = input.steps[1]!
    each.steps = [{ action: "Open the item", expect: [{ kind: "textContains", text: "Not in the dialog" }] }]
    const driver = new ListDriver(2, 2)
    const report = await run(driver, input)
    expect(report.steps[1]!.status).toBe("failed")
    expect(report.steps[1]!.recoveries).toEqual([])
    expect(driver.performed.some(action => action.type === "dismissOverlay")).toBe(false)
  })
})
