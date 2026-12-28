import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { analyzeImpact, fileRoute, grammarAvailable, scanRepository } from "../src"

const repo = (name: string) => fileURLToPath(new URL(`../../../fixtures/repos/${name}`, import.meta.url))

describe("web extraction (tree-sitter tsx)", () => {
  it("finds React Router routes, test ids, links, navigate() edges and forms", async () => {
    const model = await scanRepository(repo("react-app"))
    expect(model.routes.map(route => [route.path, route.component, route.dynamic])).toEqual(expect.arrayContaining([
      ["/", "Home", false], ["/login", "LoginPage", false], ["/orders", "OrdersPage", false], ["/orders/:orderId", "OrdersPage", true],
    ]))
    expect(model.elements.filter(element => element.testId).map(element => element.testId).sort()).toEqual(["email", "login-submit", "nav-login", "password", "refresh-orders"])
    expect(model.navEdges.map(edge => `${edge.from}->${edge.to}`)).toEqual(expect.arrayContaining(["App->/login", "LoginPage->/orders"]))
    expect(model.forms).toHaveLength(1)
    expect(model.forms[0]).toMatchObject({ screen: "LoginPage", submit: { label: "Sign in", testId: "login-submit" } })
    expect(model.forms[0]!.fields.map(field => [field.name, field.required])).toEqual([["email", true], ["password", true]])
  })

  it("maps Next.js app/ file routes, dropping route groups", async () => {
    const model = await scanRepository(repo("next-app"))
    expect(model.routes.map(route => route.path).sort()).toEqual(["/", "/items/:id", "/login", "/settings/profile"])
    expect(fileRoute("pages/blog/[slug].tsx")).toEqual({ path: "/blog/:slug", dynamic: true })
    expect(fileRoute("pages/_app.tsx")).toBeUndefined()
  })

  it("extracts Express app.get/post and router.post routes with HTTP methods", async () => {
    const model = await scanRepository(repo("express-app"))
    expect(model.routes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "/", method: "GET" }),
      expect.objectContaining({ path: "/auth/login", method: "GET" }),
      expect.objectContaining({ path: "/auth/github", method: "GET" }),
      expect.objectContaining({ path: "/chats", method: "GET" }),
      expect.objectContaining({ path: "/chats", method: "POST" }),
      expect.objectContaining({ path: "/upload", method: "POST" }),
    ]))
  })
})

describe("android extraction (manifest, XML, Kotlin, Java)", () => {
  it("reads launcher, deep links, layouts, navigation and Compose", async () => {
    const model = await scanRepository(repo("android-app"))
    expect(model.android).toMatchObject({ packageName: "com.example.shop", launcherActivity: ".MainActivity", deepLinks: ["shop://cart"] })
    expect(model.screens.map(screen => `${screen.kind}:${screen.name}`)).toEqual(expect.arrayContaining([
      "activity:MainActivity", "activity:SettingsActivity", "composable:CartScreen", "layout:activity_login", "fragment:cartFragment",
    ]))
    expect(model.elements).toEqual(expect.arrayContaining([
      expect.objectContaining({ testId: "checkout_button", screen: "CartScreen" }),
      expect.objectContaining({ testId: "sign_in_button", label: "Sign in", role: "button" }),
      expect.objectContaining({ testId: "email", label: "Email address", role: "input" }),
      expect.objectContaining({ label: "Remove item" }),
    ]))
    expect(model.routes.map(route => route.path)).toEqual(expect.arrayContaining(["cart", "checkout", "order/{id}", "shop://cart"]))
    expect(model.navEdges.map(edge => edge.to)).toEqual(expect.arrayContaining(["checkout", "checkoutFragment"]))
  })
})

describe("ios extraction (tree-sitter swift)", () => {
  it.runIf(grammarAvailable("swift"))("finds SwiftUI views and accessibility identifiers", async () => {
    const model = await scanRepository(repo("ios-app"))
    expect(model.screens).toEqual([expect.objectContaining({ name: "LoginView", kind: "view" })])
    expect(model.elements.map(element => element.testId).filter(Boolean).sort()).toEqual(["email_field", "sign_in"])
    expect(model.elements).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Forgot password", role: "link" })]))
  })
})

describe("impact analysis", () => {
  it("walks reverse references from a changed file to screens and routes", async () => {
    const model = await scanRepository(repo("react-app"))
    const impact = analyzeImpact(model, ["src/api.ts"])
    expect(impact.impactedFiles).toEqual(expect.arrayContaining(["src/api.ts", "src/pages/OrdersPage.tsx", "src/App.tsx"]))
    expect(impact.routes.map(route => route.path)).toEqual(expect.arrayContaining(["/orders"]))
  })

  it("rates auth changes critical", async () => {
    const model = await scanRepository(repo("react-app"))
    expect(analyzeImpact(model, ["src/pages/LoginPage.tsx"]).risk).toBe("CRITICAL")
  })
})

describe("file-system route inference", () => {
  it("only treats pages/ and app/ files as routes in a Next.js repository", async () => {
    const { extractWeb } = await import("../src/extract/web")
    const source = "export default function FeedbackPage() { return <div /> }\n"
    const react = await extractWeb("src/pages/FeedbackPage.tsx", source)
    expect(react.routes).toEqual([])
    const next = await extractWeb("src/pages/FeedbackPage.tsx", source, { fileRoutes: true })
    expect(next.routes.map(route => route.path)).toEqual(["/FeedbackPage"])
    // The Next fixture still reports its app/ routes.
    const model = await scanRepository(repo("next-app"))
    expect(model.routes.map(route => route.path).sort()).toEqual(["/", "/items/:id", "/login", "/settings/profile"])
  })

  it("only treats object literals with route keys as routes", async () => {
    const { extractWeb } = await import("../src/extract/web")
    const source = [
      "const fields = [{ path: 'title', label: 'Title' }]",
      "const router = createBrowserRouter([{ path: '/items', element: <ItemsPage /> }])",
    ].join("\n")
    const facts = await extractWeb("src/routes.tsx", source)
    expect(facts.routes.map(route => route.path)).toEqual(["/items"])
  })
})
