import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import type { UiNode } from "@uta/core"
import {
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

describe("the map that learned steps form", () => {
  const home = screen(["Shop", "Profile"])
  const profile = screen(["Orders", "Sign out"])
  const orders = screen(["Invoice", "Help"])
  const tap = (name: string) => ({ type: "tap" as const, target: { role: "button", name } })
  const learned = () => {
    const store = new SkillStore(join(tempDir("uta-sk-"), "skills.json"))
    store.remember("app", "Open profile", home, tap("Profile"), undefined, profile)
    store.remember("app", "Open orders", profile, tap("Orders"), undefined, orders)
    store.remember("app", "Open invoice", orders, tap("Invoice"))
    return store
  }

  it("finds the steps to a screen where a step or a label is known", () => {
    const store = learned()
    expect(store.routeToStep("app", "Open invoice", home)?.map(skill => skill.step)).toEqual(["open profile", "open orders"])
    expect(store.routeToStep("app", "Open invoice", orders)).toEqual([])
    expect(store.routeToLabel("app", "Invoice", home)).toHaveLength(2)
    expect(store.routeToLabel("app", "Nowhere", home)).toBeUndefined()
    expect(store.routeToStep("other", "Open invoice", home)).toBeUndefined()
  })

  it("does not route through a step that stopped working", () => {
    const store = learned()
    const id = store.lookupMatch("app", "Open orders", profile)!.id
    for (let i = 0; i < SKILL_QUARANTINE_THRESHOLD; i++) store.recordFailure(id)
    expect(store.routeToStep("app", "Open invoice", home)).toBeUndefined()
  })

  it("keeps apart the same step learned on two screens", () => {
    const store = learned()
    store.remember("app", "Open help", home, tap("Shop"))
    store.remember("app", "Open help", orders, tap("Help"))
    store.recordFailure(store.lookupMatch("app", "Open help", orders)!.id)
    expect(store.all().filter(skill => skill.step === "open help").map(skill => skill.failures)).toEqual([0, 1])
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
