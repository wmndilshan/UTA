import { describe, expect, it } from "vitest"
import { emptySignals, type Observation, type UiNode } from "@uta/core"
import type { AppModel } from "@uta/code-intel"
import { buildKnowledgeModel, generateStatefulSuite } from "../src"

describe("ApplicationKnowledgeModel and Stateful Workflow Generation", () => {
  const mockAppModel: AppModel = {
    root: "/repo",
    platforms: ["web"],
    screens: [
      { name: "LoginPage", file: "src/Login.tsx", platform: "web", kind: "page", route: "/login" },
      { name: "DashboardPage", file: "src/Dashboard.tsx", platform: "web", kind: "page", route: "/dashboard" },
    ],
    routes: [
      { path: "/login", component: "LoginPage", file: "src/App.tsx", platform: "web", dynamic: false },
      { path: "/dashboard", component: "DashboardPage", file: "src/App.tsx", platform: "web", dynamic: false },
    ],
    elements: [
      { screen: "LoginPage", role: "input", testId: "email", label: "Email Address", platform: "web", file: "src/Login.tsx" },
      { screen: "LoginPage", role: "input", testId: "password", label: "Password", platform: "web", file: "src/Login.tsx" },
      { screen: "LoginPage", role: "button", testId: "submit-btn", label: "Sign in", platform: "web", file: "src/Login.tsx" },
    ],
    forms: [
      {
        screen: "LoginPage",
        file: "src/Login.tsx",
        platform: "web",
        fields: [
          { name: "email", type: "email", testId: "email", required: true },
          { name: "password", type: "password", testId: "password", required: true },
        ],
        submit: { label: "Sign in", testId: "submit-btn" },
      },
    ],
    navEdges: [
      { platform: "web", from: "LoginPage", to: "DashboardPage", file: "src/Login.tsx" },
    ],
    declarations: {},
    references: {},
    skipped: [],
  }

  it("builds knowledge model from AppModel with provenance and auth boundaries", () => {
    const knowledge = buildKnowledgeModel({
      platform: "web",
      appModel: mockAppModel,
      story: "As a user I want to log into my dashboard safely",
    })

    expect(knowledge.screens.length).toBe(2)
    expect(knowledge.screens[0]?.provenance).toBe("source_derived")
    expect(knowledge.auth?.loginRoute).toBe("/login")
    expect(knowledge.auth?.publicScreens).toContain("LoginPage")
    expect(knowledge.auth?.authenticatedScreens).toContain("DashboardPage")
    expect(knowledge.forms.length).toBe(1)
    expect(knowledge.forms[0]?.rules[0]?.required).toBe(true)

    // Workflows synthesized
    const wfIds = knowledge.workflows.map(w => w.id)
    expect(wfIds).toContain("auth-positive")
    expect(wfIds).toContain("auth-negative-bad-password")
    expect(wfIds).toContain("auth-negative-empty-fields")
    expect(wfIds).toContain("nav-LoginPage-to-DashboardPage")

    const authPos = knowledge.workflows.find(w => w.id === "auth-positive")
    expect(authPos?.provenance).toBe("user_requirement")
  })

  it("incorporates live UI observations with 'observed' provenance", () => {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        { id: "btn-live", role: "button", name: "Live Observed Button", enabled: true, clickable: true, children: [] },
      ],
    }
    const obs: Observation = {
      platform: "web",
      snapshotId: "snap-live",
      capturedAt: new Date().toISOString(),
      signature: "sig-live",
      truncated: false,
      root,
      nodeCount: 2,
      app: { appId: "https://shop.example", location: "/checkout", title: "Checkout Screen", foreground: true },
      signals: emptySignals(),
    }

    const knowledge = buildKnowledgeModel({
      platform: "web",
      observation: obs,
    })

    expect(knowledge.screens.some(s => s.name === "Checkout Screen" && s.provenance === "observed")).toBe(true)
    expect(knowledge.elements.some(e => e.id === "btn-live" && e.provenance === "observed")).toBe(true)
  })

  it("generates an executable stateful test suite from knowledge model", () => {
    const knowledge = buildKnowledgeModel({
      platform: "web",
      appModel: mockAppModel,
    })

    const suite = generateStatefulSuite(knowledge)
    expect(suite.length).toBeGreaterThan(0)

    for (const testCase of suite) {
      expect(testCase.setup.launch).toBe(true)
      expect(testCase.steps.length).toBeGreaterThan(0)
      expect(testCase.tags).toContain("stateful")
      expect(testCase.invariants.some(inv => inv.kind === "noCrash")).toBe(true)
    }
  })

  it("does not invent auth workflows for observation-only apps without login UI", () => {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        {
          id: "nav-forms",
          role: "button",
          name: "FORMS",
          text: "FORMS",
          testId: "com.example:id/nav_forms",
          resourceId: "com.example:id/nav_forms",
          clickable: true,
          enabled: true,
          children: [],
        },
        {
          id: "nav-settings",
          role: "button",
          name: "SETTINGS",
          text: "SETTINGS",
          testId: "com.example:id/nav_settings",
          resourceId: "com.example:id/nav_settings",
          clickable: true,
          enabled: true,
          children: [],
        },
      ],
    }
    const obs: Observation = {
      platform: "android",
      snapshotId: "snap-dash",
      capturedAt: new Date().toISOString(),
      signature: "sig-dash",
      truncated: false,
      root,
      nodeCount: 3,
      app: { appId: "com.example", location: "com.example/.Main", title: "Dashboard", foreground: true },
      signals: emptySignals(),
    }
    const knowledge = buildKnowledgeModel({ platform: "android", observation: obs })
    expect(knowledge.auth).toBeUndefined()
    expect(knowledge.workflows.some(w => w.category === "authentication")).toBe(false)
    const suite = generateStatefulSuite(knowledge)
    expect(suite.every(tc => !/log ?in|sign ?in/i.test(tc.title))).toBe(true)
  })
})

