import type { ApplicationKnowledgeModel, TestCase } from "@uta/core"

export interface FeatureCoverageEntry {
  id: string
  name: string
  category: string
  isTested: boolean
  executedCasesCount: number
  riskLevel: "critical" | "high" | "medium" | "low"
}

export interface FunctionalCoverageReport {
  summary: {
    featureCoveragePercent: number
    screenCoveragePercent: number
    workflowCompletionRate: number
    riskWeightedCoveragePercent: number
    denominatorDescription: string
  }
  features: {
    discoveredCount: number
    testedCount: number
    untestedCount: number
    list: FeatureCoverageEntry[]
  }
  screens: {
    discoveredCount: number
    visitedCount: number
    unvisitedCount: number
    visitedScreens: string[]
    unvisitedScreens: string[]
  }
  workflows: {
    totalWorkflows: number
    executedWorkflows: number
    completedWorkflows: number
    failedWorkflows: number
  }
  coverageGaps: {
    unreachedFeatures: Array<{ featureId: string; name: string; reason: string }>
    unverifiedStateTransitions: string[]
    budgetExhaustedFeatures: string[]
    requiresHumanAuthentication: boolean
  }
}

/**
 * Whether a case exercises a feature category: one of its tags names the category or one of its
 * words (a case tagged "search" exercises "search_filter"). Generated cases carry category tags,
 * not feature ids, so without this no generated case is ever counted.
 */
export function caseExercisesCategory(testCase: TestCase, category: string | undefined): boolean {
  const words = new Set(String(category ?? "").toLowerCase().split(/[^a-z]+/).filter(Boolean))
  return (testCase.tags ?? []).some(tag => words.has(tag.toLowerCase()))
}

/**
 * Computes multi-dimensional functional coverage metrics across the discovered application model.
 */
export function calculateFunctionalCoverage(params: {
  knowledgeModel?: ApplicationKnowledgeModel
  discoveredFeatures?: Array<{ id: string; name: string; category?: string }>
  executedCases: TestCase[]
  caseOutcomes: Array<{ key: string; status: "pass" | "fail" | "error" }>
  budgetExhausted?: boolean
  /** Screens the session actually reached, when the knowledge model does not list screens. */
  visitedScreens?: string[]
}): FunctionalCoverageReport {
  const { knowledgeModel, discoveredFeatures = [], executedCases, caseOutcomes, budgetExhausted, visitedScreens } = params

  const modelFeatures = (knowledgeModel?.workflows ?? []).map(w => ({ id: w.id, name: w.title, category: w.category }))
  const allFeatures = modelFeatures.length > 0
    ? modelFeatures
    : discoveredFeatures.map(f => ({ id: f.id, name: f.name, category: f.category || "ui" }))

  const executedCaseKeys = new Set(caseOutcomes.map(c => c.key))
  const passedCaseKeys = new Set(caseOutcomes.filter(c => c.status === "pass").map(c => c.key))
  const failedCaseKeys = new Set(caseOutcomes.filter(c => c.status === "fail" || c.status === "error").map(c => c.key))

  const featureEntries: FeatureCoverageEntry[] = allFeatures.map((f: any) => {
    // Check if any executed test case references this feature or its name
    const matchingCases = executedCases.filter(
      c =>
        c.key.toLowerCase().includes(f.id.toLowerCase()) ||
        c.title.toLowerCase().includes(f.name.toLowerCase()) ||
        c.tags?.some(t => t.toLowerCase() === f.id.toLowerCase()) ||
        caseExercisesCategory(c, f.category),
    )
    const isTested = matchingCases.some(c => executedCaseKeys.has(c.key))
    const isCritical = /auth|login|checkout|payment|delete|order|credit/i.test(f.name + f.id)
    const isHigh = /create|update|save|search|form/i.test(f.name + f.id)

    return {
      id: f.id,
      name: f.name,
      category: f.category || "general",
      isTested,
      executedCasesCount: matchingCases.filter(c => executedCaseKeys.has(c.key)).length,
      riskLevel: isCritical ? "critical" : isHigh ? "high" : "medium",
    }
  })

  const totalFeatures = featureEntries.length || 1
  const testedFeaturesCount = featureEntries.filter(f => f.isTested).length
  const untestedFeaturesCount = featureEntries.filter(f => !f.isTested).length
  const featureCoveragePercent = Number(((testedFeaturesCount / totalFeatures) * 100).toFixed(1))

  // Risk weighting (critical = 3x, high = 2x, medium = 1x)
  let totalRiskWeight = 0
  let testedRiskWeight = 0
  for (const f of featureEntries) {
    const weight = f.riskLevel === "critical" ? 3 : f.riskLevel === "high" ? 2 : 1
    totalRiskWeight += weight
    if (f.isTested) testedRiskWeight += weight
  }
  const riskWeightedCoveragePercent = Number(
    ((testedRiskWeight / (totalRiskWeight || 1)) * 100).toFixed(1),
  )

  // Screen coverage: from the knowledge model when it lists screens, else from where the session went
  const screens = (knowledgeModel?.screens ?? []) as any[]
  const screensReached = screens.length > 0 ? screens.filter((s: any) => s.visited !== false).map((s: any) => String(s.screenId)) : [...new Set(visitedScreens ?? [])]
  const screensNotReached = screens.filter((s: any) => s.visited === false).map((s: any) => String(s.screenId))
  const totalScreens = screens.length || screensReached.length || 1
  const screenCoveragePercent = Number(((screensReached.length / totalScreens) * 100).toFixed(1))

  // Workflow rates
  const totalWorkflows = executedCases.length || 1
  const executedCount = caseOutcomes.length
  const completedCount = caseOutcomes.filter(c => c.status === "pass").length
  const failedCount = caseOutcomes.filter(c => c.status === "fail" || c.status === "error").length
  const workflowCompletionRate = Number(((completedCount / totalWorkflows) * 100).toFixed(1))

  // Coverage Gaps
  const unreached = featureEntries
    .filter(f => !f.isTested)
    .map(f => ({
      featureId: f.id,
      name: f.name,
      reason: budgetExhausted
        ? "Action/time budget exhausted before exploration reached this feature"
        : "Navigation path or prerequisite form inputs not satisfied during autonomous pass",
    }))

  const requiresAuth = featureEntries.some(f => /login|auth|password|mfa/i.test(f.name) && !f.isTested)

  return {
    summary: {
      featureCoveragePercent,
      screenCoveragePercent,
      workflowCompletionRate,
      riskWeightedCoveragePercent,
      denominatorDescription: `${testedFeaturesCount} of ${totalFeatures} discovered features tested across ${screensReached.length} of ${totalScreens} screens`,
    },
    features: {
      discoveredCount: totalFeatures,
      testedCount: testedFeaturesCount,
      untestedCount: untestedFeaturesCount,
      list: featureEntries,
    },
    screens: {
      discoveredCount: totalScreens,
      visitedCount: screensReached.length,
      unvisitedCount: screensNotReached.length,
      visitedScreens: screensReached,
      unvisitedScreens: screensNotReached,
    },
    workflows: {
      totalWorkflows,
      executedWorkflows: executedCount,
      completedWorkflows: completedCount,
      failedWorkflows: failedCount,
    },
    coverageGaps: {
      unreachedFeatures: unreached,
      unverifiedStateTransitions: screensNotReached.map((s: string) => `Transition to screen: ${s}`),
      budgetExhaustedFeatures: budgetExhausted ? unreached.map(u => u.featureId) : [],
      requiresHumanAuthentication: requiresAuth,
    },
  }
}
