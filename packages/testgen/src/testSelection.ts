import type { TestCase } from "@uta/core"
import type { ImpactReport } from "@uta/code-intel"

export interface SelectedTestCase {
  testCase: TestCase
  score: number
  reasons: string[]
}

export interface TestSelectionOptions {
  impact: ImpactReport
  testCases: TestCase[]
  minScoreThreshold?: number
  maxSelected?: number
}

export interface TestSelectionReport {
  selected: SelectedTestCase[]
  unselected: SelectedTestCase[]
  totalCases: number
  selectionRatio: number
}

/**
 * Intelligently scores and selects test cases based on an ImpactReport.
 * Correlates changed routes, screen names, security/business traits,
 * affected UI elements, and regression history tags.
 */
export function selectRegressionTests(options: TestSelectionOptions): TestSelectionReport {
  const { impact, testCases, minScoreThreshold = 15, maxSelected } = options
  const selected: SelectedTestCase[] = []
  const unselected: SelectedTestCase[] = []

  const impactedScreenNames = Array.from(new Set(impact.screens.map(s => s.name.toLowerCase())))
  const impactedRoutePaths = Array.from(new Set(impact.routes.map(r => r.path.toLowerCase())))
  const impactedTraits = Array.from(new Set(impact.traits.map(t => t.toLowerCase())))

  for (const tc of testCases) {
    let score = 0
    const reasons: string[] = []

    const titleLower = tc.title.toLowerCase()
    const tagsLower = tc.tags.map(t => t.toLowerCase())
    const stepsText = tc.steps.map(s => `${s.action} ${s.expected ?? ""} ${JSON.stringify(s.do ?? "")}`).join(" ").toLowerCase()

    // 1. Direct screen / route relevance (+35)
    for (const screen of impactedScreenNames) {
      if (titleLower.includes(screen) || tagsLower.includes(screen) || stepsText.includes(screen)) {
        score += 35
        reasons.push(`matches impacted screen "${screen}" (+35)`)
        break
      }
    }

    for (const route of impactedRoutePaths) {
      if (route && (titleLower.includes(route) || stepsText.includes(route))) {
        score += 30
        reasons.push(`matches impacted route "${route}" (+30)`)
        break
      }
    }

    // 2. Trait relevance (+20 per trait)
    for (const trait of impactedTraits) {
      if (tagsLower.includes(trait) || titleLower.includes(trait) || stepsText.includes(trait)) {
        score += 20
        reasons.push(`covers impacted trait "${trait}" (+20)`)
      }
    }

    // 3. Changed files keyword correlation (+15)
    for (const file of impact.changedFiles) {
      const baseName = file.split("/").pop()?.replace(/\.[^/.]+$/, "").toLowerCase()
      if (baseName && baseName.length > 3 && (titleLower.includes(baseName) || stepsText.includes(baseName))) {
        score += 15
        reasons.push(`mentions changed module "${baseName}" (+15)`)
        break
      }
    }

    // 4. Defect / Regression tag safeguard (+10)
    if (tagsLower.includes("regression") || tagsLower.includes("defect")) {
      score += 10
      reasons.push("historical regression/defect test safeguard (+10)")
    }

    const item: SelectedTestCase = { testCase: tc, score, reasons }
    if (score >= minScoreThreshold) {
      selected.push(item)
    } else {
      unselected.push(item)
    }
  }

  // Rank selected descending by score
  selected.sort((a, b) => b.score - a.score)

  let finalSelected = selected
  if (maxSelected !== undefined && maxSelected > 0 && selected.length > maxSelected) {
    const trimmed = selected.slice(maxSelected)
    unselected.push(...trimmed)
    finalSelected = selected.slice(0, maxSelected)
  }

  return {
    selected: finalSelected,
    unselected,
    totalCases: testCases.length,
    selectionRatio: testCases.length > 0 ? finalSelected.length / testCases.length : 0,
  }
}

