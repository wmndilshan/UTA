import { describe, expect, it } from "vitest"
import {
  actionToPlaywrightCode,
  assertionToPlaywrightCode,
  exportDefectRegressionScript,
  exportToPlaywrightScript,
  queryToPlaywrightLocator,
} from "../src/playwrightExporter"
import { TestCase } from "@uta/core"

describe("Milestone G: Executable Playwright TypeScript Regression Test Generation", () => {
  it("converts ElementQuery into semantic Playwright locators", () => {
    expect(queryToPlaywrightLocator({ testId: "submit-btn" })).toBe("page.getByTestId('submit-btn')")
    expect(queryToPlaywrightLocator({ role: "button", name: "Save Changes" })).toBe("page.getByRole('button', { name: 'Save Changes' })")
    expect(queryToPlaywrightLocator({ text: "Welcome back" })).toBe("page.getByText('Welcome back')")
  })

  it("keeps a record's scope and contained text when exporting", () => {
    expect(queryToPlaywrightLocator({ role: "row", hasText: "Keells" })).toBe("page.getByRole('row').filter({ hasText: 'Keells' })")
    expect(queryToPlaywrightLocator({ role: "row", hasText: ["20% off", "HNB"] })).toBe(
      "page.getByRole('row').filter({ hasText: '20% off' }).filter({ hasText: 'HNB' })",
    )
    expect(queryToPlaywrightLocator({ role: "button", name: "Review", within: { role: "row", hasText: "HNB" } })).toBe(
      "page.getByRole('row').filter({ hasText: 'HNB' }).getByRole('button', { name: 'Review' })",
    )
    expect(queryToPlaywrightLocator({ role: "row", index: 2 })).toBe("page.getByRole('row').nth(2)")
  })

  it("converts ActionSpecs to Playwright execution statements", () => {
    const tapStatements = actionToPlaywrightCode({
      type: "tap",
      target: { role: "button", name: "Checkout" },
    })
    expect(tapStatements).toEqual(["await page.getByRole('button', { name: 'Checkout' }).click();"])

    const typeStatements = actionToPlaywrightCode({
      type: "typeText",
      target: { testId: "email-input" },
      text: "alice@example.com",
      clear: true,
      submit: true,
    })
    expect(typeStatements).toEqual([
      "await page.getByTestId('email-input').fill('alice@example.com');",
      "await page.keyboard.press('Enter');",
    ])

    const dragStatements = actionToPlaywrightCode({
      type: "drag",
      target: { testId: "task-101" },
      to: { testId: "column-done" },
    })
    expect(dragStatements).toEqual([
      "await page.getByTestId('task-101').dragTo(page.getByTestId('column-done'));",
    ])
  })

  it("converts Assertions to Playwright expect assertions", () => {
    const visibleAssertion = assertionToPlaywrightCode({
      kind: "visible",
      query: { role: "heading", name: "Dashboard" },
    })
    expect(visibleAssertion).toEqual(["await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();"])

    const recordAssertion = assertionToPlaywrightCode({
      kind: "recordPersisted",
      query: { testId: "order-row" },
      expectedValues: { orderId: "#9988", total: "$120.00" },
    })
    expect(recordAssertion.some(l => l.includes("#9988"))).toBe(true)
    expect(recordAssertion.some(l => l.includes("$120.00"))).toBe(true)
  })

  it("exports a complete, valid Playwright test script from a TestCase", () => {
    const testCase = TestCase.parse({
      key: "REG-CRUD-01",
      title: "Create and persist new product record",
      tags: ["crud", "persistence"],
      steps: [
        {
          action: "Navigate to form and enter title",
          do: { type: "typeText", target: { testId: "product-name" }, text: "Wireless Headphones", clear: true, submit: false },
        },
        {
          action: "Click save product",
          do: { type: "tap", target: { role: "button", name: "Save" } },
          expect: [
            { kind: "visible", query: { text: "Wireless Headphones" } },
          ],
        },
      ],
    })

    const script = exportToPlaywrightScript(testCase, { baseUrl: "https://shop.example.com" })

    expect(script).toContain("import { test, expect } from 'playwright/test';")
    expect(script).toContain("test('executes autonomous business workflow', async ({ page }) => {")
    expect(script).toContain("await page.goto(process.env.AUT_BASE_URL ?? 'https://shop.example.com');")
    expect(script).toContain("await page.getByTestId('product-name').fill('Wireless Headphones');")
    expect(script).toContain("await page.getByRole('button', { name: 'Save' }).click();")
    expect(script).toContain("await expect(page.getByText('Wireless Headphones')).toBeVisible();")
  })

  it("exports an executable defect reproduction script from a DiscoveredDefect", () => {
    const defect = {
      id: "defect-val-bypass-42",
      kind: "validation_bypass",
      title: "Negative quantity accepted",
      severity: "high",
      status: "confirmed",
      description: "Entering -5 was accepted without validation error",
    }

    const script = exportDefectRegressionScript({
      defect,
      targetUrl: "https://shop.example.com/checkout",
      reproductionSteps: [
        {
          action: "Enter negative quantity",
          do: { type: "typeText", target: { testId: "qty-input" }, text: "-5", clear: true, submit: false },
        },
        {
          action: "Submit checkout",
          do: { type: "tap", target: { role: "button", name: "Place Order" } },
          expect: [{ kind: "fieldInvalid", query: { testId: "qty-input" } }],
        },
      ],
    })

    expect(script).toContain("REPRODUCIBLE DEFECT REGRESSION TEST")
    expect(script).toContain("Defect ID   : defect-val-bypass-42")
    expect(script).toContain("await page.goto(process.env.AUT_BASE_URL ?? 'https://shop.example.com/checkout');")
    expect(script).toContain("await expect(page.getByTestId('qty-input')).toHaveAttribute('aria-invalid', 'true');")
  })
})
