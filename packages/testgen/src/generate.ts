import { z } from "zod"
import { TestCase, type Platform, type TestCaseInput, type TestStep } from "@uta/core"
import type { AppModel, FormInfo, ImpactReport } from "@uta/code-intel"
import { completeJson, type LlmUsage, type ModelSpec } from "@uta/llm"

const slug = (value: string) => value.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toUpperCase().slice(0, 40) || "ROOT"

export interface SmokeOptions {
  platform: Platform
  maxRoutes?: number
  /** Fail on browser console errors (web). Off by default: many apps log noise. */
  strictConsole?: boolean
}

/**
 * Deterministic smoke suite from the code model: launch, then every static route
 * (web) or deep link (android) must render a non-blank screen without crashing.
 * No model is involved, so the suite is reproducible and free to run in CI.
 */
export function generateSmokeSuite(model: AppModel | undefined, options: SmokeOptions): TestCase[] {
  const invariants: TestCaseInput["invariants"] = [{ kind: "noCrash" }]
  if (options.platform === "web" && options.strictConsole) invariants.push({ kind: "noConsoleErrors" })
  // API-only backends (Express routes with HTTP methods, no UI screens/elements) do not expose rich a11y trees.
  const apiOnly = Boolean(
    model &&
    options.platform === "web" &&
    model.screens.length === 0 &&
    model.elements.length === 0 &&
    model.routes.some(route => route.method),
  )
  const launchExpect = apiOnly
    ? [{ kind: "appInForeground" as const }, { kind: "noCrash" as const }, { kind: "no500Errors" as const }]
    : [{ kind: "notBlank" as const, minNodes: 3 }, { kind: "appInForeground" as const }]
  const launch: TestCaseInput = {
    key: "SMOKE-LAUNCH",
    title: apiOnly ? "API root responds without crash" : "App launches to a usable screen",
    platforms: [options.platform],
    tags: ["smoke", "generated", ...(apiOnly ? ["api"] : [])],
    setup: { launch: true },
    steps: [{ action: "Wait for the first screen", do: { type: "wait", ms: 1000 }, expect: launchExpect }],
    invariants,
    source: "smoke:launch",
  }
  const cases: TestCaseInput[] = [launch]
  const max = options.maxRoutes ?? 25

  if (model && options.platform === "web") {
    // Browser smoke navigates GET/HEAD/ALL (and legacy SPA routes without method).
    // POST/PUT/PATCH/DELETE are listed in the model for code-intel but not auto-navigated.
    const routes = model.routes
      .filter(route =>
        route.platform === "web" &&
        !route.dynamic &&
        !route.path.includes("*") &&
        (!route.method || route.method === "GET" || route.method === "HEAD" || route.method === "ALL"),
      )
      .slice(0, max)
    for (const route of routes) {
      // Route elements are not asserted: they may only render after interaction.
      // API JSON responses often have few a11y nodes — use textContains/noCrash friendly expects.
      const isLikelyApi = Boolean(route.method) || /\/(api|auth|chats?|health)\b/i.test(route.path) || route.path === "/"
      cases.push({
        key: `SMOKE-ROUTE-${slug(route.path)}`,
        title: `Route ${route.path} renders`,
        platforms: ["web"],
        tags: ["smoke", "generated", ...(route.method ? ["api", route.method.toLowerCase()] : [])],
        setup: { launch: true },
        steps: [{
          action: `Open ${route.path}`,
          do: { type: "navigate", url: route.path },
          expect: isLikelyApi
            ? [{ kind: "appInForeground" }, { kind: "noCrash" }, { kind: "no500Errors" }]
            : [{ kind: "notBlank", minNodes: 3 }, { kind: "noNetworkErrors" }],
        }],
        invariants,
        source: `smoke:route:${route.file}`,
      })
    }
  }

  if (model?.android && options.platform === "android") {
    for (const link of model.android.deepLinks.filter(link => !link.includes("{")).slice(0, max)) {
      cases.push({
        key: `SMOKE-LINK-${slug(link)}`,
        title: `Deep link ${link} opens a screen`,
        platforms: ["android"],
        tags: ["smoke", "generated"],
        setup: { launch: true },
        steps: [{ action: `Open deep link ${link}`, do: { type: "openDeepLink", url: link }, expect: [{ kind: "notBlank", minNodes: 3 }, { kind: "appInForeground" }] }],
        invariants,
        source: "smoke:deeplink",
      })
    }
  }
  return cases.map(testCase => TestCase.parse(testCase))
}

const SAMPLE_VALUES: Record<string, string> = {
  email: "qa.user@example.com", password: "Str0ng!Passw0rd", tel: "+15555550123", number: "42", url: "https://example.com",
  date: "2025-01-15", search: "test", text: "Test value", textarea: "Test value",
}

function sampleFor(field: FormInfo["fields"][number]): string {
  const hint = `${field.name ?? ""} ${field.label ?? ""}`.toLowerCase()
  if (/mail/.test(hint)) return SAMPLE_VALUES.email!
  if (/pass/.test(hint)) return SAMPLE_VALUES.password!
  if (/phone|tel|mobile/.test(hint)) return SAMPLE_VALUES.tel!
  if (/name/.test(hint)) return "Test User"
  return SAMPLE_VALUES[field.type ?? "text"] ?? "Test value"
}

/** Happy-path and required-field cases for each extracted form (drafts for review). */
export function generateFormCases(model: AppModel, platform: Platform): TestCase[] {
  const cases: TestCaseInput[] = []
  const routeOf = (screen?: string) => model.routes.find(route => route.component === screen && !route.dynamic)?.path
  model.forms.filter(form => form.platform === platform && form.fields.length > 0).forEach((form, index) => {
    const name = form.screen ?? `form${index + 1}`
    const fillable = form.fields.filter(field => !["checkbox", "radio", "hidden", "file", "select"].includes(field.type ?? "text"))
    const query = (field: FormInfo["fields"][number]) => (field.testId ? { testId: field.testId } : { text: field.label ?? field.name ?? "" })
    const fillSteps: TestStep[] = fillable.filter(field => field.testId || field.label || field.name).map(field => ({
      action: `Enter ${field.label ?? field.name ?? field.testId} as "${sampleFor(field)}"`,
      do: { type: "typeText", target: query(field), text: sampleFor(field), clear: true, submit: false },
    }))
    const submitLabel = form.submit?.label
    const submit: TestStep | undefined = form.submit?.testId || submitLabel
      ? { action: `Tap "${submitLabel ?? form.submit!.testId}"`, do: { type: "tap", target: form.submit!.testId ? { testId: form.submit!.testId } : { role: "button", name: submitLabel! } } }
      : undefined
    if (!submit || fillSteps.length === 0) return
    const path = routeOf(form.screen)
    const setup = { launch: true, reset: false, ...(path ? { path } : {}) }
    cases.push({
      key: `FORM-${slug(name)}-HAPPY`,
      title: `${name}: submit with valid values`,
      platforms: [platform],
      tags: ["generated", "form", "needs-review"],
      setup,
      steps: [...fillSteps, { ...submit, expected: "The form is accepted and no validation error is shown" }],
      invariants: [{ kind: "noCrash" }],
      source: `form:${form.file}:${form.line ?? 0}`,
    })
    const required = form.fields.filter(field => field.required)
    if (required.length) {
      cases.push({
        key: `FORM-${slug(name)}-REQUIRED`,
        title: `${name}: required fields are enforced`,
        platforms: [platform],
        tags: ["generated", "form", "negative", "needs-review"],
        setup,
        steps: [{ ...submit, expected: `A validation message is shown for ${required.map(field => field.label ?? field.name).join(", ")}` }],
        invariants: [{ kind: "noCrash" }],
        source: `form:${form.file}:${form.line ?? 0}`,
      })
    }
  })
  return cases.map(testCase => TestCase.parse(testCase))
}

const DraftSchema = z.object({
  cases: z.array(z.object({
    key: z.string(),
    title: z.string(),
    tags: z.array(z.string()).default([]),
    steps: z.array(z.object({ action: z.string(), data: z.string().optional(), expected: z.string().optional() })).min(1),
  })).min(1).max(12),
})

export interface DraftRequest {
  platform: Platform
  /** User story, acceptance criteria or Gherkin. */
  story?: string
  impact?: ImpactReport
  model?: AppModel
}

/** Compact, budgeted context about the app for the drafting model (≈ iOS ContextPack). */
export function contextPack(model: AppModel | undefined, platform: Platform, impact?: ImpactReport, budgetChars = 6000): string {
  if (!model) return "(no source model)"
  const routes = (impact?.routes.length ? impact.routes : model.routes.filter(route => route.platform === platform)).map(route => `${route.path}${route.component ? ` → ${route.component}` : ""}`)
  const screens = (impact?.screens.length ? impact.screens : model.screens.filter(screen => screen.platform === platform)).map(screen => `${screen.name} (${screen.kind})`)
  const elements = model.elements.filter(element => element.platform === platform && (element.testId || element.label)).map(element => `${element.screen ?? "?"}: ${element.role} ${element.testId ? `testId=${element.testId}` : ""} ${element.label ? `"${element.label}"` : ""}`.trim())
  const lines = [
    impact ? `Changed: ${impact.changedFiles.slice(0, 20).join(", ")}\nRisk: ${impact.risk} (${impact.traits.join(", ") || "no traits"})` : "",
    `Routes:\n${routes.slice(0, 60).join("\n")}`,
    `Screens:\n${screens.slice(0, 60).join("\n")}`,
    `Elements:\n${elements.slice(0, 150).join("\n")}`,
  ].filter(Boolean).join("\n\n")
  return lines.length > budgetChars ? `${lines.slice(0, budgetChars)}\n…` : lines
}

/** Drafts plain-language cases with a model. Drafts are tagged for human review before use. */
export async function draftCases(spec: ModelSpec, request: DraftRequest, usage?: LlmUsage): Promise<TestCase[]> {
  const system = [
    "You write concise, executable end-to-end test cases for a QA agent that drives the app UI.",
    "Each step is one user action in plain language, e.g. 'Tap \"Sign in\"', 'Enter \"qa@example.com\" into Email', 'Open /settings'.",
    "Put exact on-screen texts in double quotes. Expected results must be observable on screen; quote texts you expect.",
    "Cover the happy path first, then the most valuable negative and boundary cases. Use only screens, labels and test ids from the context; never invent credentials.",
    'Output shape: {"cases":[{"key":"AUTH-001","title":"...","tags":["..."],"steps":[{"action":"...","data":"optional","expected":"optional"}]}]}',
  ].join("\n")
  const user = [`Platform: ${request.platform}`, request.story ? `Story / acceptance criteria:\n${request.story}` : "", `App context:\n${contextPack(request.model, request.platform, request.impact)}`].filter(Boolean).join("\n\n")
  const draft = await completeJson(spec, { system, user }, DraftSchema, usage)
  return draft.cases.map(item => TestCase.parse({
    key: item.key.replace(/[^A-Za-z0-9_.-]/g, "-"),
    title: item.title,
    platforms: [request.platform],
    tags: [...new Set([...item.tags, "generated", "needs-review"])],
    steps: item.steps,
    invariants: [{ kind: "noCrash" }],
    source: request.story ? "draft:story" : "draft:impact",
  }))
}

export interface CaseIssue {
  key: string
  step: number
  message: string
}

/** Flags steps whose test ids are not in the code model (≈ iOS TestSpecificationValidator). */
export function validateAgainstModel(cases: TestCase[], model: AppModel): CaseIssue[] {
  const known = new Set(model.elements.map(element => element.testId).filter(Boolean))
  const issues: CaseIssue[] = []
  for (const testCase of cases) {
    testCase.steps.forEach((step, index) => {
      const target = step.do && "target" in step.do ? step.do.target : undefined
      if (target?.testId && !known.has(target.testId)) issues.push({ key: testCase.key, step: index + 1, message: `testId "${target.testId}" not found in source` })
    })
  }
  return issues
}
