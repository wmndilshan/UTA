import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"
import { ActionSpec, containsBounded, screenTokens, type UiNode } from "@uta/core"

/** ≈ iOS StepSkill.quarantineThreshold — consecutive replay failures before a skill is sidelined. */
export const SKILL_QUARANTINE_THRESHOLD = 3

const Skill = z.object({
  id: z.string().optional(),
  app: z.string(),
  step: z.string(),
  /** Primary action (always present for backward compatibility). */
  spec: ActionSpec,
  /**
   * Ordered action sequence for this step (skill graph node). When longer than 1,
   * replay performs actions[0..n-2] then proposes actions[n-1] (≈ iOS StepSkill.actions).
   */
  actions: z.array(ActionSpec).optional(),
  tokens: z.array(z.string()),
  postTokens: z.array(z.string()).optional(),
  uses: z.number().int().default(0),
  successes: z.number().int().default(0),
  failures: z.number().int().default(0),
  consecutiveFailures: z.number().int().default(0),
  quarantined: z.boolean().default(false).optional(),
  updatedAt: z.string(),
})
export type Skill = z.infer<typeof Skill>

/** OpenClaw-style named procedure: trigger patterns → ordered natural-language / IR steps. */
const SkillGraphNode = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  steps: z.array(z.string()).min(1),
  tags: z.array(z.string()).default([]),
  triggerPatterns: z.array(z.string()).default([]),
  usageCount: z.number().int().default(0),
  successRate: z.number().min(0).max(1).default(1),
  version: z.number().int().default(1),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type SkillGraphNode = z.infer<typeof SkillGraphNode>

const normalize = (step: string) => step.trim().toLowerCase().replace(/\s+/g, " ")

function jaccard(a: string[], b: string[]): number {
  const left = new Set(a)
  const right = new Set(b)
  if (left.size === 0 && right.size === 0) return 1
  let shared = 0
  for (const token of left) if (right.has(token)) shared++
  return shared / (left.size + right.size - shared)
}

function skillId(app: string, step: string): string {
  return `${normalize(app)}::${normalize(step)}`.replace(/[^a-z0-9:_-]+/g, "_").slice(0, 160)
}

/** Refuse skills that would persist secret-shaped typed values (≈ iOS StepSkillStore). */
export function skillLooksSecret(spec: ActionSpec): boolean {
  if (spec.type !== "typeText") return false
  const text = spec.text ?? ""
  return /password\s*=|passwd|secret|api[_-]?key|token\s*=|Bearer\s+[A-Za-z0-9._-]{20,}/i.test(text)
    || (text.length >= 24 && /^(?=.*[A-Za-z])(?=.*\d)[^\s]+$/.test(text) && !text.includes("@"))
}

export interface SkillMatch {
  id: string
  /** Full sequence to replay for this step. */
  actions: ActionSpec[]
  score: number
}

/**
 * Verified steps remembered as (app, step text, screen) → action sequence, replayed when
 * the same step meets a similar screen (≈ iOS StepSkill + ScreenSignature ≥ 0.85).
 * Quarantine after consecutive replay failures; refuse secret-shaped typeText.
 */
export class SkillStore {
  private skills: Skill[]

  constructor(private readonly file: string, private readonly threshold = 0.85) {
    const parsed = existsSync(file)
      ? z.array(Skill).catch([]).parse(JSON.parse(readFileSync(file, "utf8")))
      : []
    this.skills = parsed.map(skill => ({
      ...skill,
      id: skill.id ?? skillId(skill.app, skill.step),
      actions: skill.actions?.length ? skill.actions : [skill.spec],
      successes: skill.successes ?? skill.uses ?? 0,
      failures: skill.failures ?? 0,
      consecutiveFailures: skill.consecutiveFailures ?? 0,
      quarantined: skill.quarantined ?? false,
    }))
  }

  /** Backward-compatible: first action of the best matching non-quarantined skill. */
  lookup(app: string, step: string, screen: UiNode): ActionSpec | undefined {
    return this.lookupMatch(app, step, screen)?.actions[0]
  }

  lookupMatch(app: string, step: string, screen: UiNode): SkillMatch | undefined {
    const tokens = screenTokens(screen)
    let best: { skill: Skill; score: number } | undefined
    for (const skill of this.skills) {
      if (skill.quarantined) continue
      if (skill.app !== app || skill.step !== normalize(step)) continue
      const score = jaccard(skill.tokens, tokens)
      if (score >= this.threshold && (!best || score > best.score)) best = { skill, score }
    }
    if (!best) return undefined
    const actions = best.skill.actions?.length ? best.skill.actions : [best.skill.spec]
    return { id: best.skill.id ?? skillId(best.skill.app, best.skill.step), actions, score: best.score }
  }

  remember(app: string, step: string, screen: UiNode, spec: ActionSpec, extraActions?: ActionSpec[]): boolean {
    const sequence = extraActions?.length ? extraActions : [spec]
    if (sequence.some(skillLooksSecret)) return false
    const tokens = [...new Set(screenTokens(screen))].slice(0, 300)
    const key = normalize(step)
    const id = skillId(app, key)
    const existing = this.skills.find(skill => skill.app === app && skill.step === key && jaccard(skill.tokens, tokens) >= this.threshold)
    const now = new Date().toISOString()
    if (existing) {
      existing.spec = sequence[sequence.length - 1]!
      existing.actions = sequence
      existing.uses = (existing.uses ?? 0) + 1
      existing.successes = (existing.successes ?? 0) + 1
      existing.consecutiveFailures = 0
      existing.quarantined = false
      existing.updatedAt = now
      existing.id = existing.id ?? id
    } else {
      this.skills.push({
        id,
        app,
        step: key,
        spec: sequence[sequence.length - 1]!,
        actions: sequence,
        tokens,
        uses: 1,
        successes: 1,
        failures: 0,
        consecutiveFailures: 0,
        quarantined: false,
        updatedAt: now,
      })
    }
    this.persist()
    return true
  }

  recordSuccess(id: string): void {
    const skill = this.skills.find(s => (s.id ?? skillId(s.app, s.step)) === id)
    if (!skill) return
    skill.uses = (skill.uses ?? 0) + 1
    skill.successes = (skill.successes ?? 0) + 1
    skill.consecutiveFailures = 0
    skill.quarantined = false
    skill.updatedAt = new Date().toISOString()
    this.persist()
  }

  recordFailure(id: string): void {
    const skill = this.skills.find(s => (s.id ?? skillId(s.app, s.step)) === id)
    if (!skill) return
    skill.failures = (skill.failures ?? 0) + 1
    skill.consecutiveFailures = (skill.consecutiveFailures ?? 0) + 1
    if (skill.consecutiveFailures >= SKILL_QUARANTINE_THRESHOLD) skill.quarantined = true
    skill.updatedAt = new Date().toISOString()
    this.persist()
  }

  all(): Skill[] {
    return [...this.skills]
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.skills, null, 1))
  }
}

/**
 * Named multi-step procedures with trigger patterns (inspired by OpenClaw SkillHandler).
 * Used to attach reusable workflows (e.g. "share product by email") the agent can match later.
 */
export class SkillGraphStore {
  private nodes: SkillGraphNode[]

  constructor(private readonly file: string) {
    if (!existsSync(file)) {
      this.nodes = []
      return
    }
    const raw = JSON.parse(readFileSync(file, "utf8"))
    const list = Array.isArray(raw) ? raw : raw.skills ?? raw.nodes ?? []
    this.nodes = z.array(SkillGraphNode).catch([]).parse(list)
  }

  match(utterance: string): SkillGraphNode | undefined {
    const hay = utterance.trim().toLowerCase()
    let best: { node: SkillGraphNode; score: number } | undefined
    for (const node of this.nodes) {
      let score = 0
      for (const pattern of node.triggerPatterns) {
        const p = pattern.toLowerCase()
        if (hay.includes(p) || (p.startsWith("/") && safeRegexTest(p, hay))) score += 1
      }
      if (hay.includes(node.name.toLowerCase())) score += 0.5
      if (score > 0 && (!best || score > best.score)) best = { node, score }
    }
    return best?.node
  }

  remember(input: {
    name: string
    description: string
    steps: string[]
    tags?: string[]
    triggerPatterns?: string[]
  }): SkillGraphNode {
    const now = new Date().toISOString()
    const existing = this.nodes.find(n => n.name.toLowerCase() === input.name.toLowerCase())
    if (existing) {
      existing.steps = input.steps
      existing.description = input.description
      existing.tags = input.tags ?? existing.tags
      existing.triggerPatterns = input.triggerPatterns ?? existing.triggerPatterns
      existing.version += 1
      existing.updatedAt = now
      this.persist()
      return existing
    }
    const node: SkillGraphNode = {
      id: `graph_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      name: input.name,
      description: input.description,
      steps: input.steps,
      tags: input.tags ?? [],
      triggerPatterns: input.triggerPatterns ?? [input.name],
      usageCount: 0,
      successRate: 1,
      version: 1,
      createdAt: now,
      updatedAt: now,
    }
    this.nodes.push(node)
    this.persist()
    return node
  }

  recordUsage(id: string, success: boolean): void {
    const node = this.nodes.find(n => n.id === id)
    if (!node) return
    const prev = node.usageCount
    node.usageCount = prev + 1
    node.successRate = (node.successRate * prev + (success ? 1 : 0)) / node.usageCount
    node.updatedAt = new Date().toISOString()
    this.persist()
  }

  all(): SkillGraphNode[] {
    return [...this.nodes]
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify({ skills: this.nodes }, null, 2))
  }
}

function safeRegexTest(patternWithSlashes: string, hay: string): boolean {
  const body = patternWithSlashes.slice(1).replace(/\/[a-z]*$/i, "")
  try {
    return new RegExp(body, "i").test(hay)
  } catch {
    return false
  }
}

/**
 * Labels the agent should scroll-hunt for when a step cannot resolve its target.
 * Prefer quoted phrases, then stable control words like Share (in-app, not browser chrome).
 */
export function huntLabelsFromInstruction(instruction: string): string[] {
  const labels: string[] = []
  for (const match of instruction.matchAll(/"([^"]{2,80})"/g)) {
    if (match[1]) labels.push(match[1])
  }
  const lower = instruction.toLowerCase()
  if (/\bshare\b/.test(lower)) {
    for (const word of ["Share", "share", "Share this", "Share product"]) labels.push(word)
  }
  if (/\bgmail\b/.test(lower)) labels.push("Gmail")
  // Only hunt Email/Mail when the instruction is about opening/sharing mail apps,
  // not when typing into an email credential field.
  if (/\b(share|send|open|choose|pick).{0,24}\b(email|mail)\b|\b(email|mail)\b.{0,16}\b(app|client)\b/i.test(instruction)) {
    labels.push("Email", "Mail")
  }
  return [...new Set(labels)]
}

export function screenHasAnyLabel(root: UiNode, labels: string[]): boolean {
  const nodes = flattenLabels(root)
  return labels.some(label => {
    const needle = label.trim().toLowerCase()
    if (!needle) return false
    return nodes.some(hay => containsBounded(hay, needle))
  })
}

/** True when every hunt label is on screen. A visible collection name is not enough on its own. */
export function screenHasAllLabels(root: UiNode, labels: string[]): boolean {
  return labels.length > 0 && labels.every(label => screenHasAnyLabel(root, [label]))
}

function flattenLabels(root: UiNode): string[] {
  const out: string[] = []
  const walk = (node: UiNode) => {
    out.push([node.name, node.text, node.value, node.placeholder, node.testId].filter(Boolean).join(" ").toLowerCase())
    for (const child of node.children) walk(child)
  }
  walk(root)
  return out
}
