import { describe, expect, it } from "vitest"
import {
  classMatches,
  formatPercent,
  formatScoreMatrix,
  scoreDefectDetection,
  type ScoredApp,
  type ScoredPrediction,
} from "./defectScorer"

const app = (appId: string, kinds: string[]): ScoredApp => ({
  appId,
  seededDefects: kinds.map((kind, i) => ({ defectId: `${appId}#${i}`, kind })),
})

const predictions = (kinds: string[]) => kinds.map(kind => ({ kind }))

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items]
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map(rest => [item, ...rest]))
}

describe("defectScorer", () => {
  describe("known TP / FP / FN counts", () => {
    it("TP 2 / FP 1 / FN 1: three labels, three findings, two of them real", () => {
      const result = scoreDefectDetection(
        [app("a", ["noop_button", "validation_bypass", "filter_inaccuracy"])],
        { a: predictions(["noop_button", "validation_bypass", "silent_backend"]) },
      )
      expect(result).toMatchObject({
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 1,
        unmatchedPredictions: 1,
        duplicates: 0,
        healthyControlFindings: 0,
        totalGroundTruthDefects: 3,
      })
      expect(result.precision).toBeCloseTo(2 / 3)
      expect(result.recall).toBeCloseTo(2 / 3)
      expect(result.f1).toBeCloseTo(2 / 3)
      expect(result.supported).toBe(true)
    })

    it("duplicate reports are false positives: TP 1 / FP 2 / FN 0, precision 1/3", () => {
      // One real defect reported three times. Only the first report credits it; the other two
      // are repeats. Counting them as neither TP nor FP would leave precision at 100%.
      const result = scoreDefectDetection([app("a", ["noop_button"])], {
        a: predictions(["noop_button", "noop_button", "noop_button"]),
      })
      expect(result).toMatchObject({
        truePositives: 1,
        falsePositives: 2,
        duplicates: 2,
        falseNegatives: 0,
      })
      expect(result.precision).toBeCloseTo(1 / 3)
      expect(result.recall).toBe(1)
      expect(result.f1).toBeCloseTo(0.5)
    })

    it("an extra distinct finding is an unmatched false positive, not a duplicate", () => {
      const result = scoreDefectDetection([app("a", ["noop_button"])], {
        a: predictions(["noop_button", "validation_bypass"]),
      })
      expect(result).toMatchObject({ truePositives: 1, falsePositives: 1, unmatchedPredictions: 1, duplicates: 0 })
      expect(result.precision).toBeCloseTo(0.5)
      expect(result.recall).toBe(1)
    })

    it("healthy-control findings are false positives: TP 0 / FP 2 / FN 0", () => {
      const result = scoreDefectDetection([app("healthy", [])], {
        healthy: predictions(["noop_button", "filter_inaccuracy"]),
      })
      expect(result).toMatchObject({
        truePositives: 0,
        falsePositives: 2,
        falseNegatives: 0,
        healthyControlFindings: 2,
        totalGroundTruthDefects: 0,
      })
    })

    it("mixed run: labeled app plus healthy control", () => {
      const result = scoreDefectDetection(
        [app("a", ["noop_button"]), app("healthy", [])],
        { a: predictions(["noop_button"]), healthy: predictions(["noop_button", "filter_inaccuracy"]) },
      )
      expect(result).toMatchObject({
        truePositives: 1,
        falseNegatives: 0,
        falsePositives: 2,
        healthyControlFindings: 2,
        unmatchedPredictions: 0,
      })
      expect(result.precision).toBeCloseTo(1 / 3)
      expect(result.recall).toBe(1)
    })

    it("nothing found on a defective app: TP 0 / FP 0 / FN 3, recall 0", () => {
      const result = scoreDefectDetection([app("a", ["noop_button", "validation_bypass", "filter_inaccuracy"])], {})
      expect(result).toMatchObject({ truePositives: 0, falsePositives: 0, falseNegatives: 3 })
      expect(result.recall).toBe(0)
      expect(result.precision).toBeNull()
      expect(result.f1).toBeNull()
      expect(result.supported).toBe(false)
    })

    it("every finding wrong: TP 0 / FP 1 / FN 1, precision 0, recall 0, F1 0", () => {
      const result = scoreDefectDetection([app("a", ["noop_button"])], { a: predictions(["silent_backend"]) })
      expect(result).toMatchObject({ truePositives: 0, falsePositives: 1, falseNegatives: 1 })
      expect(result.precision).toBe(0)
      expect(result.recall).toBe(0)
      expect(result.f1).toBe(0)
      expect(result.supported).toBe(true)
    })

    it("every finding on a labeled app is counted exactly once, whatever order they arrive in", () => {
      const scenarios: Array<{ labels: string[]; findings: string[]; expected: Record<string, number> }> = [
        {
          labels: ["noop_button", "filter_inaccuracy", "sorting_inaccuracy"],
          findings: ["noop_button", "noop_button", "filter_inaccuracy", "filter_inaccuracy", "filter_inaccuracy", "validation_bypass", "silent_backend"],
          // 3 matched, 2 repeats, 2 findings no label covers
          expected: { truePositives: 3, falsePositives: 4, duplicates: 2, unmatchedPredictions: 2, falseNegatives: 0 },
        },
        {
          labels: ["sorting_inaccuracy", "validation_bypass"],
          findings: ["filter_inaccuracy", "sorting_inaccuracy", "filter_inaccuracy"],
          // Only the sorting label can be matched; the other two findings repeat it
          expected: { truePositives: 1, falsePositives: 2, duplicates: 2, unmatchedPredictions: 0, falseNegatives: 1 },
        },
      ]
      for (const { labels, findings, expected } of scenarios) {
        for (const order of permutations(findings)) {
          const result = scoreDefectDetection([app("a", labels)], { a: predictions(order) })
          expect(result, `findings ${order.join(",")}`).toMatchObject(expected)
          // Accounting identities: findings = TP + FP, FP = its three causes, labels = TP + FN.
          expect(result.truePositives + result.falsePositives).toBe(findings.length)
          expect(result.falsePositives).toBe(result.duplicates + result.unmatchedPredictions + result.healthyControlFindings)
          expect(result.truePositives + result.falseNegatives).toBe(labels.length)
        }
      }
    })
  })

  describe("scores the evaluation data cannot support are withheld, never 100%", () => {
    it("no labeled defects: all percentages null, rendered as n/a", () => {
      const allHealthy = scoreDefectDetection([app("healthy", [])], { healthy: predictions(["noop_button"]) })
      expect(allHealthy.supported).toBe(false)
      expect(allHealthy.precision).toBeNull()
      expect(allHealthy.recall).toBeNull()
      expect(allHealthy.f1).toBeNull()
      expect(formatPercent(allHealthy.precision)).toBe("n/a")
      expect(formatPercent(1)).toBe("100.0%")
    })

    it("empty ground truth with findings: nothing is scored", () => {
      const result = scoreDefectDetection([], { a: predictions(["noop_button"]) })
      expect(result).toMatchObject({
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        unscoredFindings: 1,
        unscoredApps: ["a"],
      })
      expect(result.supported).toBe(false)
    })

    it("findings on apps the ground truth does not label are reported, not dropped", () => {
      const result = scoreDefectDetection([app("a", ["noop_button"])], {
        a: predictions(["noop_button"]),
        "unlabeled-app": predictions(["noop_button", "filter_inaccuracy"]),
        "unlabeled-empty": [],
      })
      expect(result).toMatchObject({
        truePositives: 1,
        falsePositives: 0,
        unscoredFindings: 2,
        unscoredApps: ["unlabeled-app"],
      })
      // Recall needs only the labels; precision would have to ignore two findings.
      expect(result.recall).toBe(1)
      expect(result.precision).toBeNull()
      expect(result.f1).toBeNull()
      expect(result.supported).toBe(false)
    })
  })

  describe("ground truth that is missing or unreadable is an error", () => {
    it("refuses to score without ground truth", () => {
      expect(() => scoreDefectDetection(undefined as unknown as ScoredApp[], { a: predictions(["noop_button"]) }))
        .toThrow(/\[BLOCKED\].*ground truth/)
      expect(() => scoreDefectDetection(null as unknown as ScoredApp[], {})).toThrow(/\[BLOCKED\]/)
    })

    it("rejects a label it could not match instead of scoring it as a miss by the agent", () => {
      const malformed: Array<[string, unknown]> = [
        ["application without appId", [{ seededDefects: [] }]],
        ["application without seededDefects", [{ appId: "a" }]],
        ["label with an empty kind", [{ appId: "a", seededDefects: [{ defectId: "a#0", kind: "  " }] }]],
        ["label without kind", [{ appId: "a", seededDefects: [{ defectId: "a#0" }] }]],
        ["label without defectId", [{ appId: "a", seededDefects: [{ kind: "noop_button" }] }]],
        ["defectId listed twice", [{ appId: "a", seededDefects: [{ defectId: "a#0", kind: "noop_button" }, { defectId: "a#0", kind: "silent_backend" }] }]],
        ["application listed twice", [{ appId: "a", seededDefects: [] }, { appId: "a", seededDefects: [] }]],
      ]
      for (const [name, apps] of malformed) {
        expect(() => scoreDefectDetection(apps as ScoredApp[], {}), name).toThrow(/ground truth:/)
      }
    })
  })

  describe("regression: the Milestone K scorer this replaces", () => {
    // The Phase 7 Milestone K scoring loop as committed in 8539fb0, transcribed. It walked the
    // seeded defects and never consumed a match, and never incremented falsePositives.
    function milestoneK(apps: ScoredApp[], predictionsByApp: Record<string, ScoredPrediction[] | undefined>) {
      let truePositives = 0
      let falsePositives = 0
      let falseNegatives = 0
      for (const app of apps) {
        const discovered = predictionsByApp[app.appId] ?? []
        for (const seeded of app.seededDefects) {
          const match = discovered.find(finding =>
            finding.kind === seeded.kind || (finding.kind === "filter_inaccuracy" && seeded.kind.includes("inaccuracy")))
          if (match) truePositives++
          else falseNegatives++
        }
      }
      return {
        truePositives, falsePositives, falseNegatives,
        precision: truePositives / Math.max(1, truePositives + falsePositives),
      }
    }

    it("no longer reports 100% precision for a run in which half the findings are fabricated", () => {
      const labels = [app("a", ["noop_button", "noop_button", "validation_bypass"])]
      const found = { a: predictions(["noop_button", "totally_made_up"]) }

      // One real finding credited both same-kind labels; the invented one was never examined.
      expect(milestoneK(labels, found)).toMatchObject({ truePositives: 2, falsePositives: 0, falseNegatives: 1 })
      expect(milestoneK(labels, found).precision).toBe(1)

      expect(scoreDefectDetection(labels, found)).toMatchObject({
        truePositives: 1,
        falsePositives: 1,
        unmatchedPredictions: 1,
        falseNegatives: 2,
      })
      expect(scoreDefectDetection(labels, found).precision).toBe(0.5)
    })

    it("scores the input Milestone K was built for, where the two agree", () => {
      // Three distinct labels each found once, nothing invented: the one case the old loop got right.
      const labels = [app("a", ["noop_button", "validation_bypass", "filter_inaccuracy"])]
      const found = { a: predictions(["noop_button", "validation_bypass", "filter_inaccuracy"]) }
      const corrected = scoreDefectDetection(labels, found)
      expect(corrected.truePositives).toBe(milestoneK(labels, found).truePositives)
      expect(corrected).toMatchObject({ truePositives: 3, falsePositives: 0, falseNegatives: 0 })
    })
  })

  describe("Milestone C edge cases (identity = class + location)", () => {
    const appWith = (appId: string, labels: Array<Pick<import("./defectScorer").ScoredGroundTruthDefect, "defectId" | "kind" | "aliases" | "location" | "reference" | "actual">>): ScoredApp => ({
      appId,
      seededDefects: labels,
    })

    const finding = (kind: string, extra: Partial<import("./defectScorer").ScoredPrediction> = {}) => ({ kind, ...extra })

    it("1. no predictions on known defects: FN = all, recall 0, precision withheld", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{ defectId: "a#1", kind: "noop_button", location: { urlPattern: "#/x$" } }])],
        {},
      )
      expect(result).toMatchObject({ truePositives: 0, falsePositives: 0, falseNegatives: 1 })
      expect(result.recall).toBe(0)
      expect(result.precision).toBeNull()
    })

    it("2. one correct detection (class and location): TP 1", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{ defectId: "a#1", kind: "incorrect_calculation", location: { urlPattern: "#/loans$" } }])],
        { a: [finding("incorrect_calculation", { location: "http://127.0.0.1:4280/#/loans", title: "Late fee wrong" })] },
      )
      expect(result).toMatchObject({ truePositives: 1, falsePositives: 0, falseNegatives: 0 })
      expect(result.matches[0]).toMatchObject({ outcome: "true_positive", defectId: "a#1" })
    })

    it("3. one fabricated finding: FP, itemized with its reason", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{ defectId: "a#1", kind: "noop_button" }])],
        { a: [finding("made_up_kind", { location: "http://x/#/y" })] },
      )
      expect(result).toMatchObject({ truePositives: 0, falsePositives: 1, unmatchedPredictions: 1 })
      expect(result.matches[0]).toMatchObject({ outcome: "false_positive", reason: "no labeled defect of kind made_up_kind on this app" })
    })

    it("4. duplicate detection: counted as duplicate AND false positive", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{ defectId: "a#1", kind: "noop_button" }])],
        { a: [finding("noop_button"), finding("noop_button")] },
      )
      expect(result).toMatchObject({ truePositives: 1, falsePositives: 1, duplicates: 1 })
      expect(result.matches[1]).toMatchObject({ outcome: "false_positive", defectId: "a#1", reason: "repeat report of a#1" })
    })

    it("5. two same-kind defects, two same-kind findings: maximum matching pairs both", () => {
      const result = scoreDefectDetection(
        [appWith("a", [
          { defectId: "a#1", kind: "noop_button", location: { urlPattern: "#/members$" } },
          { defectId: "a#2", kind: "noop_button", location: { urlPattern: "#/tools$" } },
        ])],
        { a: [
          finding("noop_button", { location: "http://x/#/tools", targetLabel: "Add tool" }),
          finding("noop_button", { location: "http://x/#/members", targetLabel: "Export CSV" }),
        ] },
      )
      expect(result).toMatchObject({ truePositives: 2, falsePositives: 0, falseNegatives: 0 })
    })

    it("6. right kind at the wrong location: false positive, listed as rejected with the reason", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{ defectId: "a#1", kind: "noop_button", location: { urlPattern: "#/members$" } }])],
        { a: [finding("noop_button", { location: "http://x/#/tools", targetLabel: "Add tool" })] },
      )
      expect(result).toMatchObject({ truePositives: 0, falsePositives: 1, falseNegatives: 1 })
      expect(result.matches[0]).toMatchObject({
        outcome: "false_positive", defectId: "a#1",
        reason: "location http://x/#/tools does not match /#/members$/",
      })
      expect(result.rejected).toHaveLength(1)
    })

    it("6b. right kind with no location at all: not a true positive either", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{ defectId: "a#1", kind: "noop_button", location: { urlPattern: "#/members$" } }])],
        { a: [finding("noop_button")] },
      )
      expect(result.truePositives).toBe(0)
      expect(result.matches[0]?.reason).toBe("no location given")
    })

    it("7. correct detection with a partial description: still a TP, annotated partial", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{
          defectId: "a#1", kind: "noop_button",
          reference: "Clicking Export CSV downloads members.csv and shows Exported N members",
          actual: "Clicking it has no visible effect and downloads nothing",
        }])],
        { a: [finding("noop_button", { title: "Export CSV downloads nothing" })] },
      )
      expect(result.truePositives).toBe(1)
      expect(result.matches[0]?.description).toBe("partial")
    })

    it("8. healthy control with no findings: FP 0", () => {
      const result = scoreDefectDetection([appWith("healthy", [])], { healthy: [] })
      expect(result).toMatchObject({ truePositives: 0, falsePositives: 0, healthyControlFindings: 0 })
    })

    it("9. healthy control with invented findings: every one a false positive", () => {
      const result = scoreDefectDetection([appWith("healthy", [])], {
        healthy: [finding("noop_button"), finding("validation_bypass", { location: "http://x/" })],
      })
      expect(result).toMatchObject({ falsePositives: 2, healthyControlFindings: 2 })
      expect(result.matches.every(report => report.outcome === "false_positive")).toBe(true)
    })

    it("10. missing labels: findings on unlabeled apps are unscored and precision is withheld", () => {
      const result = scoreDefectDetection([appWith("a", [])], {
        a: [],
        unlisted: [finding("noop_button")],
      })
      expect(result).toMatchObject({ unscoredFindings: 1, unscoredApps: ["unlisted"] })
      expect(result.precision).toBeNull()
      expect(result.matches[0]).toMatchObject({ outcome: "unscored" })
    })

    it("11. malformed labels: an error, never a silent miss", () => {
      expect(() =>
        scoreDefectDetection(
          [appWith("a", [{ defectId: "a#1", kind: "noop_button", location: "not-an-object" as unknown as undefined }])],
          {},
        ),
      ).toThrow(/malformed location/)
    })

    it("12. no evaluated opportunities: totals zero, scores n/a", () => {
      const result = scoreDefectDetection([], {})
      expect(result).toMatchObject({ truePositives: 0, falsePositives: 0, falseNegatives: 0, supported: false })
      expect(result.matches).toEqual([])
      expect(formatPercent(result.precision)).toBe("n/a")
    })

    it("api locations compare with stored ids read as :id", () => {
      const result = scoreDefectDetection(
        [appWith("api", [{ defectId: "b#1", kind: "not_found", location: { route: "GET /api/orders/:id" } }])],
        { api: [finding("not_found", { location: "GET /api/orders/o999999" })] },
      )
      expect(result.truePositives).toBe(1)
      // A different route with the right kind is still a false positive.
      const wrongRoute = scoreDefectDetection(
        [appWith("api", [{ defectId: "b#1", kind: "not_found", location: { route: "GET /api/orders/:id" } }])],
        { api: [finding("not_found", { location: "GET /api/customers/c999999" })] },
      )
      expect(wrongRoute.truePositives).toBe(0)
      expect(wrongRoute.matches[0]?.reason).toContain("is not GET /api/orders/:id")
    })

    it("aliases count as identity; the lenient rule still applies", () => {
      const result = scoreDefectDetection(
        [appWith("a", [{ defectId: "a#1", kind: "boundary_validation_bypass", aliases: ["validation_bypass"] }])],
        { a: [finding("validation_bypass", { location: "http://x/#/tools" })] },
      )
      expect(result.truePositives).toBe(1)
    })

    it("hand-checked example: TP 1, FP 2 (1 duplicate + 1 wrong location), FN 1 — precision 33.3%, recall 50%", () => {
      const labels = [appWith("a", [
        { defectId: "fee", kind: "incorrect_calculation", location: { urlPattern: "#/loans$" } },
        { defectId: "filter", kind: "filter_inaccuracy", location: { urlPattern: "#/loans$" } },
      ])]
      const found = {
        a: [
          finding("incorrect_calculation", { location: "http://x/#/loans", title: "fee is 2.50 not 5.00" }), // TP (fee)
          finding("incorrect_calculation", { location: "http://x/#/loans" }), // duplicate of fee
          finding("filter_inaccuracy", { location: "http://x/#/tools" }), // right class, wrong page → FP
        ],
      }
      const result = scoreDefectDetection(labels, found)
      expect(result).toMatchObject({
        truePositives: 1,
        falsePositives: 2,
        duplicates: 1,
        unmatchedPredictions: 1,
        falseNegatives: 1,
      })
      expect(result.precision).toBeCloseTo(1 / 3)
      expect(result.recall).toBeCloseTo(0.5)
      expect(result.matches.map(report => report.outcome)).toEqual(["true_positive", "false_positive", "false_positive"])
    })
  })

  describe("matching", () => {
    it("applies the lenient kind rule and nothing wider", () => {
      expect(classMatches("filter_inaccuracy", { kind: "filter_inaccuracy" })).toBe(true)
      expect(classMatches("filter_inaccuracy", { kind: "sorting_inaccuracy" })).toBe(true)
      // Leniency is one-way: a specific finding never stands in for another label.
      expect(classMatches("sorting_inaccuracy", { kind: "filter_inaccuracy" })).toBe(false)
      expect(classMatches("validation_bypass", { kind: "boundary_validation_bypass" })).toBe(false)
      const result = scoreDefectDetection([app("a", ["sorting_inaccuracy"])], { a: predictions(["filter_inaccuracy"]) })
      expect(result).toMatchObject({ truePositives: 1, falseNegatives: 0, falsePositives: 0 })
    })

    it("pairs each finding with a different label, whatever order the labels are listed in", () => {
      // Taking labels first-come as listed, the filter finding would absorb the sorting label
      // through the lenient rule and strand the sorting finding. Both labels are coverable.
      const result = scoreDefectDetection([app("a", ["sorting_inaccuracy", "filter_inaccuracy"])], {
        a: predictions(["filter_inaccuracy", "sorting_inaccuracy"]),
      })
      expect(result).toMatchObject({ truePositives: 2, falsePositives: 0, falseNegatives: 0 })
    })

    it("keeps apps isolated: a finding never matches another app's label", () => {
      const result = scoreDefectDetection(
        [app("a", ["noop_button"]), app("b", ["validation_bypass"])],
        { a: predictions(["validation_bypass"]), b: predictions(["validation_bypass", "validation_bypass"]) },
      )
      expect(result).toMatchObject({
        truePositives: 1,
        falseNegatives: 1,
        falsePositives: 2,
        unmatchedPredictions: 1,
        duplicates: 1,
      })
      expect(result.recall).toBeCloseTo(0.5)
      expect(result.precision).toBeCloseTo(1 / 3)
    })
  })

  describe("formatScoreMatrix", () => {
    // Rows are matched by label: padding is checked once, as alignment, not by counting spaces.
    const columns = (text: string) => new Set(text.split("\n").filter(line => line.includes(":")).map(line => line.indexOf(":")))

    it("prints computed percentages with the false-positive breakdown", () => {
      const result = scoreDefectDetection([app("a", ["noop_button", "validation_bypass"])], {
        a: predictions(["noop_button", "noop_button"]),
      })
      const text = formatScoreMatrix("MATRIX", result)
      expect(text).toMatch(/True Positives \(matched defects\)\s+: 1/)
      expect(text).toMatch(/duplicate reports\s+: 1/)
      expect(text).toMatch(/Unmatched Ground-Truth Defects \(FN\)\s+: 1/)
      expect(text).toMatch(/Precision\s+: 50\.0%/)
      expect(text).toMatch(/Recall\s+: 50\.0%/)
      expect(text).not.toContain("Withheld")
      expect(columns(text).size).toBe(1)
    })

    it("prints n/a and the reason when the data cannot support a score — never 100%", () => {
      const unlabeled = formatScoreMatrix("MATRIX", scoreDefectDetection([app("a", ["noop_button"])], {
        a: predictions(["noop_button"]),
        "unlabeled-app": predictions(["noop_button"]),
      }))
      expect(unlabeled).toMatch(/Unscored Findings \(unlabeled apps\)\s+: 1 \(unlabeled-app\)/)
      expect(unlabeled).toMatch(/Precision\s+: n\/a/)
      expect(unlabeled).toMatch(/Recall\s+: 100\.0%/)
      expect(unlabeled).toMatch(/Withheld\s+: 1 findings are on apps the ground truth does not label/)

      const healthy = formatScoreMatrix("MATRIX", scoreDefectDetection([app("healthy", [])], {
        healthy: predictions(["noop_button"]),
      }))
      expect(healthy).toMatch(/Precision\s+: n\/a/)
      expect(healthy).toMatch(/F1-Score\s+: n\/a/)
      expect(healthy).toMatch(/Withheld\s+: the ground truth labels no defects/)
      expect(healthy).not.toContain("100.0%")
      expect(columns(healthy).size).toBe(1)
    })
  })
})
