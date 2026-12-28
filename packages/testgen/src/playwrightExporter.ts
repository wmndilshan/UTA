import type { ActionSpec, Assertion, ElementQuery, TestCase, TestStep } from "@uta/core"

export interface ExportedDefectInfo {
  id: string
  kind: string
  title: string
  severity: string
  status?: string
  description: string
}

export interface PlaywrightExportOptions {
  baseUrl?: string
  timeoutMs?: number
  headless?: boolean
  suiteName?: string
}

function escapeString(str: string): string {
  return str.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")
}

/**
 * Converts an ElementQuery into a clean semantic Playwright locator string.
 * A query scoped with `within` chains from its container; text the element must contain
 * becomes a filter.
 */
export function queryToPlaywrightLocator(query: ElementQuery): string {
  return queryToLocator(query, "page")
}

function queryToLocator(query: ElementQuery, scope: string): string {
  const base = query.within ? queryToLocator(query.within, scope) : scope
  const hasText = query.hasText ? (Array.isArray(query.hasText) ? query.hasText : [query.hasText]) : []
  const filter = (locator: string): string =>
    hasText.reduce((acc, needle) => `${acc}.filter({ hasText: '${escapeString(needle)}' })`, locator)
  let locator: string
  if (query.testId) {
    locator = `${base}.getByTestId('${escapeString(query.testId)}')`
  } else if (query.role) {
    const name = query.name || query.text
    locator = name
      ? `${base}.getByRole('${query.role}', { name: '${escapeString(name)}' })`
      : `${base}.getByRole('${query.role}')`
  } else if (query.name) {
    // If name matches button-like or input-like naming or label
    locator = `${base}.getByRole('button', { name: '${escapeString(query.name)}' })`
  } else if (query.text) {
    locator = `${base}.getByText('${escapeString(query.text)}')`
  } else if (hasText.length > 0) {
    locator = `${base}.getByText('${escapeString(hasText[0]!)}')`
  } else {
    locator = base === "page" ? "page.locator('body')" : `${base}.locator('*')`
  }
  if (hasText.length > 0) locator = filter(locator)
  return query.index !== undefined ? `${locator}.nth(${query.index})` : locator
}

/**
 * Converts an ActionSpec into Playwright TypeScript statement(s).
 */
export function actionToPlaywrightCode(spec: ActionSpec): string[] {
  const lines: string[] = []

  switch (spec.type) {
    case "tap":
      lines.push(`await ${queryToPlaywrightLocator(spec.target)}.click();`)
      break
    case "doubleTap":
      lines.push(`await ${queryToPlaywrightLocator(spec.target)}.dblclick();`)
      break
    case "typeText": {
      const loc = queryToPlaywrightLocator(spec.target)
      if (spec.clear) {
        lines.push(`await ${loc}.fill('${escapeString(spec.text)}');`)
      } else {
        lines.push(`await ${loc}.pressSequentially('${escapeString(spec.text)}');`)
      }
      if (spec.submit) {
        lines.push(`await page.keyboard.press('Enter');`)
      }
      break
    }
    case "clearText":
      lines.push(`await ${queryToPlaywrightLocator(spec.target)}.fill('');`)
      break
    case "selectOption":
      lines.push(`await ${queryToPlaywrightLocator(spec.target)}.selectOption({ label: '${escapeString(spec.option)}' });`)
      break
    case "hover":
      lines.push(`await ${queryToPlaywrightLocator(spec.target)}.hover();`)
      break
    case "drag":
      lines.push(`await ${queryToPlaywrightLocator(spec.target)}.dragTo(${queryToPlaywrightLocator(spec.to)});`)
      break
    case "scroll": {
      const dy = spec.direction === "down" ? 400 : spec.direction === "up" ? -400 : 0
      const dx = spec.direction === "right" ? 400 : spec.direction === "left" ? -400 : 0
      lines.push(`await page.mouse.wheel(${dx}, ${dy});`)
      break
    }
    case "pressKey":
      lines.push(`await page.keyboard.press('${escapeString(spec.key)}');`)
      break
    case "navigate":
      lines.push(`await page.goto('${escapeString(spec.url)}');`)
      break
    case "back":
      lines.push(`await page.goBack();`)
      break
    case "wait":
      lines.push(`await page.waitForTimeout(${spec.ms});`)
      break
    case "dismissOverlay":
      lines.push(`await page.keyboard.press('Escape');`)
      break
    default:
      lines.push(`// Unmapped action: ${(spec as any).type}`)
  }

  return lines
}

/** A pattern matching exactly the header's text, as the accessibility tree showed it. */
function headerPattern(header: string): string {
  return `/^\\s*${header.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$/`
}

/**
 * Converts an Assertion into Playwright expect assertion statements.
 */
export function assertionToPlaywrightCode(assertion: Assertion): string[] {
  const lines: string[] = []

  switch (assertion.kind) {
    case "visible":
      lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toBeVisible();`)
      break
    case "notVisible":
      lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toBeHidden();`)
      break
    case "textContains":
      if (assertion.query) {
        lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toContainText('${escapeString(assertion.text)}');`)
      } else {
        lines.push(`await expect(page.locator('body')).toContainText('${escapeString(assertion.text)}');`)
      }
      break
    case "textEquals":
      lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toHaveText('${escapeString(assertion.text)}');`)
      break
    case "valueEquals":
      lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toHaveValue('${escapeString(assertion.value)}');`)
      break
    case "urlEquals":
      lines.push(`await expect(page).toHaveURL('${escapeString(assertion.url)}');`)
      break
    case "fieldInvalid":
      lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toHaveAttribute('aria-invalid', 'true');`)
      break
    case "recordPersisted":
      for (const [key, val] of Object.entries(assertion.expectedValues)) {
        lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toContainText('${escapeString(val)}'); // ${key}`)
      }
      break
    case "searchCompleteness":
      for (const item of assertion.expectedMatches) {
        lines.push(`await expect(page.locator('body')).toContainText('${escapeString(item)}');`)
      }
      if (assertion.excludedMatches) {
        for (const item of assertion.excludedMatches) {
          lines.push(`await expect(page.locator('body')).not.toContainText('${escapeString(item)}');`)
        }
      }
      break
    case "temporalCondition":
      if (assertion.condition === "becomes_visible") {
        lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toBeVisible({ timeout: 5000 });`)
      } else if (assertion.condition === "becomes_hidden") {
        lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toBeHidden({ timeout: 5000 });`)
      } else if (assertion.condition === "text_settled" && assertion.text) {
        lines.push(`await expect(${queryToPlaywrightLocator(assertion.query)}).toContainText('${escapeString(assertion.text)}', { timeout: 5000 });`)
      }
      break
    case "columnSorted": {
      // Which text comes first depends on the application's collation, so the column passes when
      // any common ordering explains it, exactly as the oracle that found the defect decided.
      // compare(prev, curr) <= 0 is non-decreasing (asc); >= 0 is non-increasing (desc).
      const sign = assertion.order === "asc" ? -1 : 1
      lines.push(`{`)
      // By the header's visible text: its accessible name may come from a sort control inside it.
      lines.push(`  const header = page.locator('th, [role="columnheader"]').filter({ hasText: ${headerPattern(assertion.header)} });`)
      lines.push(`  await expect(header, 'the column header is present').toHaveCount(1);`)
      lines.push(`  const column = await header.evaluate(el => Array.from(el.parentElement.children).indexOf(el));`)
      lines.push(`  const values = await page.getByRole('row').evaluateAll((rows, index) => rows`)
      lines.push(`    .filter(row => !row.querySelector('th, [role="columnheader"]'))`)
      lines.push(`    .map(row => (row.children[index]?.textContent ?? '').trim())`)
      lines.push(`    .filter(Boolean), column);`)
      lines.push(`  const orderings = [`)
      lines.push(`    (a, b) => (a < b ? -1 : a > b ? 1 : 0),`)
      lines.push(`    (a, b) => { const x = a.toLowerCase(); const y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; },`)
      lines.push(`    (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),`)
      lines.push(`  ];`)
      lines.push(`  const sorted = orderings.some(compare => values.every((value, i) => i === 0 || ${sign} * compare(values[i - 1], value) >= 0));`)
      lines.push(`  expect(sorted, 'column "${escapeString(assertion.header)}" in ${assertion.order} order; got ' + values.join(' | ')).toBe(true);`)
      lines.push(`}`)
      break
    }
    case "noCrash":
    case "no500Errors":
    case "noNetworkErrors":
      // Handled at test harness level
      break
    default:
      lines.push(`// Unmapped assertion: ${assertion.kind}`)
  }

  return lines
}

/**
 * Exports a full TestCase to an independently runnable Playwright TypeScript file.
 */
export function exportToPlaywrightScript(
  testCase: TestCase,
  options: PlaywrightExportOptions = {},
): string {
  const { baseUrl = "http://localhost:3000", timeoutMs = 30000 } = options

  const lines: string[] = [
    `/**`,
    ` * AUTOMATICALLY GENERATED REGRESSION TEST SUITE`,
    ` * Generated by: Universal Testing Agent (UTA)`,
    ` * Test Key    : ${testCase.key}`,
    ` * Title       : ${testCase.title}`,
    ` * Tags        : ${testCase.tags?.join(", ") || "regression"}`,
    ` * Source      : ${testCase.source || "autonomous-exploration"}`,
    ` * Date        : ${new Date().toISOString()}`,
    ` */`,
    ``,
    `import { test, expect } from 'playwright/test';`,
    ``,
    `test.describe('${escapeString(testCase.key)}: ${escapeString(testCase.title)}', () => {`,
    `  test.setTimeout(${timeoutMs});`,
    ``,
    `  test('executes autonomous business workflow', async ({ page }) => {`,
    `    // 1. Initial Setup & Navigation`,
    `    // The application's address as it was during the session; set AUT_BASE_URL to replay elsewhere.`,
    `    await page.goto(process.env.AUT_BASE_URL ?? '${escapeString(baseUrl)}');`,
    `    await page.waitForLoadState('domcontentloaded');`,
    ``,
  ]

  let stepIdx = 1
  for (const step of testCase.steps) {
    lines.push(`    // Step ${stepIdx}: ${step.action}`)
    if (step.do) {
      for (const actLine of actionToPlaywrightCode(step.do)) {
        lines.push(`    ${actLine}`)
      }
    }
    if (step.expect && step.expect.length > 0) {
      for (const exp of step.expect) {
        for (const expLine of assertionToPlaywrightCode(exp)) {
          lines.push(`    ${expLine}`)
        }
      }
    }
    lines.push(``)
    stepIdx++
  }

  lines.push(`  });`)
  lines.push(`});`)
  lines.push(``)

  return lines.join("\n")
}

/**
 * Generates an executable Playwright reproduction script from a confirmed DiscoveredDefect.
 */
export function exportDefectRegressionScript(params: {
  defect: ExportedDefectInfo
  reproductionSteps: TestStep[]
  targetUrl: string
}): string {
  const { defect, reproductionSteps, targetUrl } = params

  const lines: string[] = [
    `/**`,
    ` * REPRODUCIBLE DEFECT REGRESSION TEST`,
    ` * Generated by: Universal Testing Agent (UTA)`,
    ` * Defect ID   : ${defect.id}`,
    ` * Defect Kind : ${defect.kind}`,
    ` * Severity    : ${defect.severity.toUpperCase()}`,
    ` * Status      : ${defect.status}`,
    ` * Description : ${defect.description}`,
    ` * Target URL  : ${targetUrl}`,
    ` * Date        : ${new Date().toISOString()}`,
    ` */`,
    ``,
    `import { test, expect } from 'playwright/test';`,
    ``,
    `test.describe('Defect Regression: ${escapeString(defect.title)}', () => {`,
    `  test('reproduces defect [${defect.kind}]', async ({ page }) => {`,
    `    // Setup navigation`,
    `    // The application's address as it was during the session; set AUT_BASE_URL to replay elsewhere.`,
    `    await page.goto(process.env.AUT_BASE_URL ?? '${escapeString(targetUrl)}');`,
    `    await page.waitForLoadState('domcontentloaded');`,
    ``,
  ]

  let idx = 1
  for (const step of reproductionSteps) {
    lines.push(`    // Step ${idx}: ${step.action}`)
    if (step.do) {
      for (const actLine of actionToPlaywrightCode(step.do)) {
        lines.push(`    ${actLine}`)
      }
    }
    if (step.expect) {
      for (const exp of step.expect) {
        for (const expLine of assertionToPlaywrightCode(exp)) {
          lines.push(`    ${expLine}`)
        }
      }
    }
    lines.push(``)
    idx++
  }

  lines.push(`  });`)
  lines.push(`});`)
  lines.push(``)

  return lines.join("\n")
}
