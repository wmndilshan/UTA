import { describe, expect, it } from "vitest"
import { exploreApp } from "../src"
import { FakeDriver } from "./fakeDriver"

describe("explorer", () => {
  it("opens safe entry points, never destructive ones, and records smoke cases", async () => {
    const driver = new FakeDriver(
      {
        home: { title: "Home", buttons: ["Login", "Delete account", "Submit order", "Help"] },
        login: { title: "Sign in", fields: ["Email"], buttons: ["Submit"] },
        help: { title: "Help center", text: ["Frequently asked questions"], buttons: ["Contact us"] },
      },
      { "home:Login": "login", "home:Help": "help", "login:back": "home" },
      "home",
    )
    const back = driver.perform.bind(driver)
    driver.perform = async action => {
      if (action.type === "back") driver.screen = "home"
      return back(action)
    }
    const report = await exploreApp(driver, { maxActions: 5 })
    const tapped = driver.performed.filter(action => action.type === "tap").length
    expect(tapped).toBe(2)
    expect(report.screens.map(screen => screen.title)).toEqual(["Sign in", "Help center"])
    expect(report.cases.map(testCase => testCase.steps[0]!.do)).toEqual([
      { type: "tap", target: { role: "button", name: "Login" } },
      { type: "tap", target: { role: "button", name: "Help" } },
    ])
  })

  it("explores multi-step depth with frontier tracking, cycle detection, and white-box priority", async () => {
    const driver = new FakeDriver(
      {
        home: { title: "Home", buttons: ["Catalog", "About"] },
        catalog: { title: "Catalog", buttons: ["Electronics", "Home"] },
        electronics: { title: "Electronics", buttons: ["Laptops"] },
        about: { title: "About Us", buttons: ["FAQ"] },
      },
      {
        "home:Catalog": "catalog",
        "home:About": "about",
        "catalog:Electronics": "electronics",
        "catalog:Home": "home",
      },
      "home",
    )
    const navStack: string[] = ["home"]
    const origPerform = driver.perform.bind(driver)
    driver.perform = async action => {
      if (action.type === "back") {
        navStack.pop()
        driver.screen = navStack[navStack.length - 1] ?? "home"
        return { ok: true }
      }
      const res = await origPerform(action)
      if (action.type === "tap" && res.ok) {
        navStack.push(driver.screen)
      }
      return res
    }

    const report = await exploreApp(driver, {
      maxDepth: 2,
      maxActions: 10,
      whitebox: { preferredLabels: ["Catalog"] },
    })

    // Visited screens should include depth 1 (Catalog, About) and depth 2 (Electronics)
    const screenTitles = report.screens.map(s => s.title)
    expect(screenTitles).toContain("Catalog")
    expect(screenTitles).toContain("Electronics")

    // Cycle detection on catalog:Home should be detected
    const cycle = report.screens.find(s => s.via.includes("Home") && s.isCycle)
    expect(cycle).toBeDefined()

    // Multi-step case generation for depth-2 screen
    const deepCase = report.cases.find(c => c.steps.length === 2)
    expect(deepCase).toBeDefined()
    expect(deepCase?.steps[0]?.action).toBe('Tap "Catalog"')
    expect(deepCase?.steps[1]?.action).toBe('Tap "Electronics"')
  })

  it("refuses to start on a locked device", async () => {
    const driver = new FakeDriver({ home: { title: "Home", buttons: [] } }, {}, "home")
    driver.blocker = "device is locked"
    await expect(exploreApp(driver)).rejects.toThrow(/device is locked/)
  })
})
