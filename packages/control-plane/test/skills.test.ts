import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import type { UiNode } from "@uta/core"
import {
  SkillGraphStore,
  SkillStore,
  SKILL_QUARANTINE_THRESHOLD,
  huntLabelsFromInstruction,
  screenHasAllLabels,
  screenHasAnyLabel,
  skillLooksSecret,
} from "../src"

const screen = (labels: string[]): UiNode => ({
  id: "r",
  role: "document",
  enabled: true,
  children: labels.map((name, i) => ({
    id: `e${i}`,
    role: "button",
    name,
    enabled: true,
    children: [],
  })),
})

describe("SkillStore (iOS-style learn / quarantine)", () => {
  it("remembers and replays a step on a similar screen", () => {
    const file = join(tempDir("uta-sk-"), "skills.json")
    const store = new SkillStore(file)
    const root = screen(["Login", "Email", "Submit"])
    expect(store.remember("app", 'Tap "Login"', root, { type: "tap", target: { role: "button", name: "Login" } })).toBe(true)
    expect(store.lookup("app", 'Tap "Login"', screen(["Login", "Email", "Submit"]))).toMatchObject({
      type: "tap",
      target: { role: "button", name: "Login" },
    })
    expect(store.lookup("app", 'Tap "Login"', screen(["Unrelated", "Other"]))).toBeUndefined()
  })

  it("quarantines after consecutive failures and refuses secret-shaped typeText", () => {
    const file = join(tempDir("uta-sk-"), "skills.json")
    const store = new SkillStore(file)
    const root = screen(["Share", "Cart"])
    store.remember("shop", "Tap Share", root, { type: "tap", target: { text: "Share" } })
    const id = store.lookupMatch("shop", "Tap Share", root)!.id
    for (let i = 0; i < SKILL_QUARANTINE_THRESHOLD; i++) store.recordFailure(id)
    expect(store.lookup("shop", "Tap Share", root)).toBeUndefined()
    expect(store.all().find(s => s.id === id)?.quarantined).toBe(true)

    expect(skillLooksSecret({ type: "typeText", target: { testId: "pw" }, text: "password=hunter2hunter2", clear: true, submit: false })).toBe(true)
    expect(store.remember("shop", "Type secret", root, {
      type: "typeText",
      target: { testId: "pw" },
      text: "password=hunter2hunter2",
      clear: true,
      submit: false,
    })).toBe(false)
  })

  it("stores multi-action sequences for skill-graph style replay", () => {
    const file = join(tempDir("uta-sk-"), "skills.json")
    const store = new SkillStore(file)
    const root = screen(["Share", "Gmail"])
    store.remember("chrome", "Share product", root, { type: "tap", target: { text: "Gmail" } }, [
      { type: "scroll", direction: "down", amount: 0.5 },
      { type: "tap", target: { text: "Share" } },
      { type: "tap", target: { text: "Gmail" } },
    ])
    const match = store.lookupMatch("chrome", "Share product", root)!
    expect(match.actions).toHaveLength(3)
    expect(match.actions[0]).toMatchObject({ type: "scroll" })
  })
})

describe("SkillGraphStore (OpenClaw-style procedures)", () => {
  it("matches trigger patterns and records usage", () => {
    const file = join(tempDir("uta-sg-"), "graphs.json")
    const graphs = new SkillGraphStore(file)
    graphs.remember({
      name: "share-product-email",
      description: "Share current product to email",
      steps: [
        "Scroll to find product Share",
        'Tap "Share"',
        "Choose Gmail",
        "Type recipient into To",
      ],
      triggerPatterns: ["share", "email", "mens watch share"],
      tags: ["amazon", "share"],
    })
    expect(graphs.match("please share this mens watch by email")?.name).toBe("share-product-email")
    const id = graphs.match("share")!.id
    graphs.recordUsage(id, true)
    expect(graphs.all()[0]!.usageCount).toBe(1)
  })
})

describe("scroll-hunt helpers", () => {
  it("extracts Share labels from instructions and detects them on screen", () => {
    expect(huntLabelsFromInstruction('Scroll then tap the Amazon product "Share" button')).toEqual(
      expect.arrayContaining(["Share", "share"]),
    )
    expect(screenHasAnyLabel(screen(["Add to Cart", "Share"]), ["Share"])).toBe(true)
    expect(screenHasAnyLabel(screen(["Add to Cart"]), ["Share"])).toBe(false)
  })

  it("does not treat a visible collection heading as the missing record label", () => {
    const listing = screen(["Activity feed", "Activity item 1"])
    expect(screenHasAnyLabel(listing, ["Activity item 5", "Activity feed"])).toBe(true)
    expect(screenHasAllLabels(listing, ["Activity item 5", "Activity feed"])).toBe(false)
    expect(screenHasAllLabels(screen(["Activity feed", "Activity item 5"]), ["Activity item 5", "Activity feed"])).toBe(true)
  })
})
