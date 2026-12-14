import { z } from "zod"
import { ActionSpec } from "./action"
import { Assertion } from "./assertion"
import { Platform } from "./platform"
import { ElementQuerySchema } from "./query"
import { Risk } from "./policy"

export const HumanActionKind = z.enum(["login", "otp", "captcha", "biometric", "device", "manual"])
export type HumanActionKind = z.infer<typeof HumanActionKind>

/**
 * One step as a person writes it. `action`/`expected` are plain language; `do` and
 * `expect` are optional structured forms that skip the planner and the model judge.
 */
const StepFields = z.object({
  action: z.string().min(1),
  data: z.union([z.string(), z.record(z.string())]).optional(),
  expected: z.string().optional(),
  do: ActionSpec.optional(),
  expect: z.array(Assertion).optional(),
  risk: Risk.optional().describe("May raise the computed risk, never lower it"),
  human: z.object({ kind: HumanActionKind, instructions: z.string() }).optional(),
  /** How long verification may keep re-checking this step's expectations (slow pages). */
  timeoutMs: z.number().int().min(0).max(300_000).optional(),
  /** Attach what the step shows to the report: the open dialog's text, or the whole screen's. */
  evidence: z.enum(["dialog", "screen"]).optional(),
  /** Report a failure but keep running later steps (used for list coverage). */
  continueOnFailure: z.boolean().optional(),
  /** Run this step N times in a row (each run is reported separately, e.g. one per card trick). */
  repeat: z.number().int().min(1).max(200).optional(),
  /** Act on (or read) the n-th item of an earlier `forEach` with this id, e.g. { of: results, number: 5 }. */
  item: z.object({ of: z.string(), number: z.number().int().min(1) }).optional(),
})

/**
 * Repeat `steps` for each of the first `limit` elements matching `items`.
 * In those steps, "Open the item" / "Tap the item" targets the current element.
 */
export const ForEach = z.object({
  /** Name the list so later steps can refer to its items (`item: { of: <id>, number: n }`). */
  id: z.string().optional(),
  items: ElementQuerySchema,
  limit: z.number().int().min(1).max(500),
  /**
   * Control that reveals more items (e.g. "Load More"). With it, items are counted by
   * position. Without it the list is scrolled, and items are told apart by their label
   * (recycled mobile lists drop rows that scroll away, so positions are not stable).
   */
  loadMore: ElementQuerySchema.optional(),
})
export type ForEach = z.infer<typeof ForEach>

export const TestStep = StepFields.extend({
  forEach: ForEach.optional(),
  steps: z.array(StepFields).optional(),
}).refine(step => !step.forEach || (step.steps?.length ?? 0) > 0, { message: "forEach needs steps" })
export type TestStep = z.infer<typeof TestStep>

export const TestCase = z.object({
  key: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  title: z.string(),
  platforms: z.array(Platform).min(1).default(["web", "android", "ios"]),
  tags: z.array(z.string()).default([]),
  preconditions: z.array(z.string()).default([]),
  /** Start state: launch (and optionally reset) the app before step 1. */
  setup: z.object({
    launch: z.boolean().default(true),
    /** Terminate first so the app opens on its start screen instead of resuming. */
    restart: z.boolean().default(false),
    reset: z.boolean().default(false),
    path: z.string().optional(),
  }).default({}),
  steps: z.array(TestStep).min(1),
  /** Assertions checked after every step (e.g. noCrash for smoke cases). */
  invariants: z.array(Assertion).default([]),
  source: z.string().default("file"),
})
export type TestCase = z.infer<typeof TestCase>
export type TestCaseInput = z.input<typeof TestCase>

/** A compiled step: what the control plane executes. */
export const IRStep = z.object({
  index: z.number().int(),
  /** Shown in reports, e.g. "[item 3/50] Open the item". */
  description: z.string(),
  /** What the planner reads, when it differs from the description (expanded forEach steps). */
  instruction: z.string().optional(),
  data: z.union([z.string(), z.record(z.string())]).optional(),
  spec: ActionSpec.optional().describe("Absent when the planner must derive the action from the live screen"),
  assertions: z.array(Assertion),
  expectedText: z.string().optional(),
  declaredRisk: Risk.optional(),
  human: StepFields.shape.human,
  timeoutMs: z.number().int().optional(),
  evidence: StepFields.shape.evidence,
  continueOnFailure: z.boolean().optional(),
  /** Tap this when the step's target is not listed yet (pagination). */
  revealWith: ElementQuerySchema.optional(),
  /** The step works on one list item, found at run time. */
  item: z.object({
    list: z.string(),
    query: ElementQuerySchema,
    /** 0-based */
    ordinal: z.number().int().min(0),
    act: z.enum(["tap", "read"]),
    /** "index": n-th match on the page (Load More lists); "label": n-th distinct label met while scrolling. */
    mode: z.enum(["index", "label"]),
  }).optional(),
})
export type IRStep = z.infer<typeof IRStep>

export const TestIR = z.object({
  caseKey: z.string(),
  title: z.string(),
  setup: TestCase.shape.setup,
  steps: z.array(IRStep),
  invariants: z.array(Assertion),
})
export type TestIR = z.infer<typeof TestIR>
