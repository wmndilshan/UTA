import { describe, expect, it } from "vitest"
import { evaluateObjectiveCompletion, parseObjective, updateSubgoal } from "../src/autonomy/goals"

describe("goals", () => {
  it("parses a collection objective with target count", () => {
    const parsed = parseObjective("Inspect the first 20 offers and verify details")
    expect(parsed.kinds).toContain("inspect_collection")
    expect(parsed.collectionTargetCount).toBe(20)
    expect(parsed.prefersCollectionOnly).toBe(true)
    expect(parsed.subgoals.some(s => s.id === "inspect-details")).toBe(true)
  })

  it("recognises collection objectives that name the records after the verb or as a collection", () => {
    for (const objective of [
      "Explore the admin dashboard. Discover offers, merchants, banners and review records. Open identifiable records and verify their details. Test available read-only search and filtering workflows.",
      "Explore the application, identify available offer collections, open offers, verify their details, and test available read-only filters and navigation.",
    ]) {
      const parsed = parseObjective(objective)
      expect(parsed.kinds).toContain("inspect_collection")
      expect(parsed.kinds).toContain("explore")
      // Exploring or testing workflows alongside records is not a collection-only objective.
      expect(parsed.prefersCollectionOnly).toBe(false)
      expect(parsed.subgoals.some(s => s.id === "inspect-details")).toBe(true)
    }
  })

  it("reads a read-only objective as forbidding changes, and nothing else as read-only", () => {
    expect(parseObjective("Test available read-only search and filtering workflows").readOnly).toBe(true)
    expect(parseObjective("Explore the application and test read-only filters").readOnly).toBe(true)
    expect(parseObjective("Verify invoices without modifying data").readOnly).toBe(true)
    expect(parseObjective("Inspect the first 20 offers and verify details").readOnly).toBe(false)
    expect(parseObjective().readOnly).toBe(false)
  })

  it("does not read a plain workflow objective as a collection objective", () => {
    const parsed = parseObjective("Test the checkout workflow and find defects")
    expect(parsed.kinds).not.toContain("inspect_collection")
    expect(parsed.kinds).toContain("test_workflow")
  })

  it("defaults to explore/workflow/defects when objective empty", () => {
    const parsed = parseObjective()
    expect(parsed.kinds).toEqual(["explore", "test_workflow", "find_defects"])
    expect(parsed.prefersCollectionOnly).toBe(false)
  })

  it("does not mark objective complete when detail progress is partial", () => {
    let goals = parseObjective("Inspect the first 20 records").subgoals
    goals = updateSubgoal(goals, "inspect-details", {
      status: "PARTIAL",
      progress: "10/20",
      progressCurrent: 10,
      progressTarget: 20,
    })
    goals = updateSubgoal(goals, "discover-listing", { status: "COMPLETED" })
    goals = updateSubgoal(goals, "identify-records", { status: "COMPLETED" })
    goals = updateSubgoal(goals, "verify-fields", { status: "PARTIAL" })
    goals = updateSubgoal(goals, "export-csv", { status: "COMPLETED" })
    goals = updateSubgoal(goals, "report-completion", { status: "PARTIAL" })
    goals = updateSubgoal(goals, "resolve-pagination", { status: "COMPLETED" })
    const result = evaluateObjectiveCompletion(goals)
    expect(result.overallCompleted).toBe(false)
    expect(result.incompleteSubgoals).toContain("inspect-details")
  })

  it("marks complete when all required subgoals complete", () => {
    let goals = parseObjective("Inspect the first 5 records").subgoals
    for (const g of goals) {
      if (g.kind === "supporting") goals = updateSubgoal(goals, g.id, { status: "COMPLETED" })
      else goals = updateSubgoal(goals, g.id, { status: "COMPLETED", progressCurrent: 5, progressTarget: 5 })
    }
    expect(evaluateObjectiveCompletion(goals).overallCompleted).toBe(true)
  })
})
