import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { extname, join } from "node:path"
import YAML from "yaml"
import { TestCase, type IRStep, type TestCaseInput, type TestIR, type TestStep } from "@uta/core"
import { parseExpectation } from "./language"

export function parseCase(text: string, format: "yaml" | "json" = "yaml"): TestCase {
  const raw = format === "json" ? JSON.parse(text) : YAML.parse(text)
  return TestCase.parse(raw)
}

export function loadCase(file: string): TestCase {
  return parseCase(readFileSync(file, "utf8"), extname(file) === ".json" ? "json" : "yaml")
}

export function caseToYaml(testCase: TestCase | TestCaseInput): string {
  return YAML.stringify(TestCase.parse(testCase), { lineWidth: 120 })
}

/** Directory of YAML/JSON cases (≈ iOS FileTestCaseSource + FileTestCaseStore). */
export class FileCaseStore {
  constructor(readonly dir: string) {}

  list(): { key: string; title: string; file: string; tags: string[]; platforms: string[] }[] {
    if (!existsSync(this.dir)) return []
    return readdirSync(this.dir)
      .filter(name => /\.(ya?ml|json)$/.test(name))
      .flatMap(name => {
        const file = join(this.dir, name)
        try {
          const testCase = loadCase(file)
          return [{ key: testCase.key, title: testCase.title, file, tags: testCase.tags, platforms: testCase.platforms }]
        } catch {
          return []
        }
      })
  }

  read(key: string): TestCase {
    const entry = this.list().find(item => item.key === key)
    if (!entry) throw new Error(`no test case with key ${key} in ${this.dir}`)
    return loadCase(entry.file)
  }

  write(testCase: TestCase | TestCaseInput): string {
    const parsed = TestCase.parse(testCase)
    mkdirSync(this.dir, { recursive: true })
    const file = join(this.dir, `${parsed.key}.yaml`)
    writeFileSync(file, caseToYaml(parsed))
    return file
  }
}

/** `Wait for "Text"` / `Wait until "Text" is shown`: a short pause plus a polled text check. */
const WAIT_FOR = /^wait\s+(?:for|until)\s+["“]([^"”]+)["”](?:\s+(?:is\s+|to\s+be\s+)?(?:shown|visible|displayed|appears?|loaded))?\.?$/i
/** Inside a forEach: the step that acts on (or only reads) the current item. */
const THE_ITEM = /^(?:open|tap|click|select|press)\s+(?:on\s+)?(?:the\s+)?(?:current\s+|this\s+)?item\.?$/i
const READ_ITEM = /^(?:read|record|note|check)\s+(?:the\s+)?(?:current\s+|this\s+)?item\.?$/i
/** Steps that only look at an item (no tap): "Read …", "Record …", "Note …". */
const READ_VERB = /^(?:read|record|note)\b/i

type PlainStep = Omit<TestStep, "forEach" | "steps">

function compileStep(step: PlainStep, index: number): IRStep {
  const assertions = [...(step.expect ?? [])]
  const waitFor = !step.do ? step.action.trim().match(WAIT_FOR) : null
  if (waitFor) assertions.push({ kind: "textContains", text: waitFor[1]! })
  let expectedText: string | undefined
  if (step.expected) {
    const parsed = parseExpectation(step.expected)
    assertions.push(...parsed.assertions)
    if (!parsed.complete) {
      expectedText = step.expected
      assertions.push({ kind: "judge", expectation: step.expected })
    }
  }
  return {
    index,
    description: step.action,
    data: step.data,
    spec: step.do ?? (waitFor ? { type: "wait", ms: 500 } : undefined),
    assertions,
    expectedText,
    declaredRisk: step.risk,
    human: step.human,
    timeoutMs: step.timeoutMs ?? (waitFor ? 30_000 : undefined),
    evidence: step.evidence,
    continueOnFailure: step.continueOnFailure,
  }
}

/**
 * Compiles a case into the IR the control plane executes. Structured `do`/`expect`
 * are taken as written; plain-language expectations become deterministic
 * assertions where possible, else a `judge` assertion for the model.
 * A `forEach` step expands into one reported step per item and sub-step, so every
 * item gets its own verdict; items keep going after a failure.
 */
export function compileCase(testCase: TestCase): TestIR {
  const steps: IRStep[] = []
  const lists = new Map<string, { query: NonNullable<IRStep["item"]>["query"]; mode: "index" | "label"; revealWith?: IRStep["revealWith"] }>()
  testCase.steps.forEach((step, stepNumber) => {
    if (!step.forEach && step.repeat && step.repeat > 1) {
      for (let run = 0; run < step.repeat; run++) {
        steps.push({ ...compileStep(step, steps.length), description: `[${run + 1}/${step.repeat}] ${step.action}`, instruction: step.action, continueOnFailure: step.continueOnFailure ?? true })
      }
      return
    }
    if (!step.forEach) {
      const compiled = compileStep(step, steps.length)
      if (step.item) {
        const list = lists.get(step.item.of)
        if (!list) throw new Error(`step "${step.action}" refers to list "${step.item.of}", but no earlier forEach has that id`)
        const act = READ_VERB.test(step.action.trim()) ? "read" : "tap"
        compiled.item = { list: step.item.of, query: list.query, ordinal: step.item.number - 1, act, mode: list.mode }
        if (list.revealWith) compiled.revealWith = list.revealWith
      }
      steps.push(compiled)
      return
    }
    const { items, limit, loadMore } = step.forEach
    const id = step.forEach.id ?? `list-${stepNumber + 1}`
    const mode = loadMore ? "index" : "label"
    lists.set(id, { query: items, mode, revealWith: loadMore })
    for (let item = 0; item < limit; item++) {
      for (const inner of step.steps ?? []) {
        const text = inner.action.trim()
        const act = !inner.do && THE_ITEM.test(text) ? "tap" : !inner.do && READ_ITEM.test(text) ? "read" : undefined
        const compiled = compileStep(inner, steps.length)
        steps.push({
          ...compiled,
          description: `[item ${item + 1}/${limit}] ${inner.action}`,
          instruction: inner.action,
          continueOnFailure: inner.continueOnFailure ?? true,
          ...(act ? { item: { list: id, query: items, ordinal: item, act, mode } } : {}),
          ...(act && loadMore ? { revealWith: loadMore } : {}),
        })
      }
    }
  })
  return { caseKey: testCase.key, title: testCase.title, setup: testCase.setup, steps, invariants: testCase.invariants }
}
