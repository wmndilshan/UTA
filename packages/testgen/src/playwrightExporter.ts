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
 */
export function queryToPlaywrightLocator(query: ElementQuery): string {
  if (query.testId) {
    return `page.getByTestId('${escapeString(query.testId)}')`
  }
  if (query.role) {
    const role = query.role
    const name = query.name || query.text
    if (name) {
      return `page.getByRole('${role}', { name: '${escapeString(name)}' })`
    }
    return `page.getByRole('${role}')`
  }
  if (query.name) {
    // If name matches button-like or input-like naming or label
    return `page.getByRole('button', { name: '${escapeString(query.name)}' })`
  }
  if (query.text) {
    return `page.getByText('${escapeString(query.text)}')`
  }
  return `page.locator('body')`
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
    `    await page.goto('${escapeString(baseUrl)}');`,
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
    `    await page.goto('${escapeString(targetUrl)}');`,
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
