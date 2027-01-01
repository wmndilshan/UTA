import { createHash } from "node:crypto"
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
  /** The screen the step led to. It joins skills into a map: one step's end is another's start. */
  postTokens: z.array(z.string()).optional(),
  uses: z.number().int().default(0),
  successes: z.number().int().default(0),
  failures: z.number().int().default(0),
  consecutiveFailures: z.number().int().default(0),
  quarantined: z.boolean().default(false).optional(),
  updatedAt: z.string(),
})
export type Skill = z.infer<typeof Skill>

const normalize = (step: string) => step.trim().toLowerCase().replace(/\s+/g, " ")

function jaccard(a: string[], b: string[]): number {
  const left = new Set(a)
  const right = new Set(b)
  if (left.size === 0 && right.size === 0) return 1
  let shared = 0
  for (const token of left) if (right.has(token)) shared++
  return shared / (left.size + right.size - shared)
}

/** The same step can be learned on several screens, so the screen is part of the id. */
function skillId(app: string, step: string, tokens: string[]): string {
  const screen = createHash("sha256").update([...tokens].sort().join("|")).digest("hex").slice(0, 8)
  return `${`${normalize(app)}::${normalize(step)}`.replace(/[^a-z0-9:_-]+/g, "_").slice(0, 150)}:${screen}`
}

const tokensOf = (root: UiNode) => [...new Set(screenTokens(root))].slice(0, 300)

/** Oldest skills beyond this are dropped: the whole file is rewritten on every change. */
const MAX_SKILLS = 1000
const MAX_ROUTE_STEPS = 6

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
      id: skill.id ?? skillId(skill.app, skill.step, skill.tokens),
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
    return { id: best.skill.id!, actions, score: best.score }
  }

  /** Shortest learned way from this screen to one where `step` has worked before. */
  routeToStep(app: string, step: string, from: UiNode): Skill[] | undefined {
    const known = this.skills.filter(skill => skill.app === app && skill.step === normalize(step) && !skill.quarantined)
    return known.length ? this.route(app, from, tokens => known.some(skill => jaccard(skill.tokens, tokens) >= this.threshold)) : undefined
  }

  /** Shortest learned way from this screen to one with a control or heading named `label`. */
  routeToLabel(app: string, label: string, from: UiNode): Skill[] | undefined {
    const wanted = label.trim().toLowerCase()
    return wanted ? this.route(app, from, tokens => tokens.some(token => containsBounded(token.slice(token.indexOf(":") + 1), wanted))) : undefined
  }

  /** Breadth-first over learned steps. Undefined when unknown, empty when already there. */
  private route(app: string, from: UiNode, arrived: (tokens: string[]) => boolean): Skill[] | undefined {
    const start = tokensOf(from)
    if (arrived(start)) return []
    const edges = this.skills.filter(skill => skill.app === app && !skill.quarantined && skill.postTokens?.length)
    const used = new Set<Skill>()
    let frontier: { tokens: string[]; path: Skill[] }[] = [{ tokens: start, path: [] }]
    for (let depth = 0; depth < MAX_ROUTE_STEPS && frontier.length; depth++) {
      const next: typeof frontier = []
      for (const { tokens, path } of frontier) {
        for (const edge of edges) {
          if (used.has(edge) || jaccard(edge.tokens, tokens) < this.threshold) continue
          used.add(edge)
          const reached = { tokens: edge.postTokens!, path: [...path, edge] }
          if (arrived(reached.tokens)) return reached.path
          next.push(reached)
        }
      }
      frontier = next
    }
    return undefined
  }

  remember(app: string, step: string, screen: UiNode, spec: ActionSpec, extraActions?: ActionSpec[], after?: UiNode): boolean {
    const sequence = extraActions?.length ? extraActions : [spec]
    if (sequence.some(skillLooksSecret)) return false
    const tokens = tokensOf(screen)
    const postTokens = after && tokensOf(after)
    const key = normalize(step)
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
      existing.postTokens = postTokens ?? existing.postTokens
    } else {
      this.skills.push({
        id: skillId(app, key, tokens),
        app,
        step: key,
        spec: sequence[sequence.length - 1]!,
        actions: sequence,
        tokens,
        ...(postTokens ? { postTokens } : {}),
        uses: 1,
        successes: 1,
        failures: 0,
        consecutiveFailures: 0,
        quarantined: false,
        updatedAt: now,
      })
      if (this.skills.length > MAX_SKILLS) this.skills = this.skills.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).slice(-MAX_SKILLS)
    }
    this.persist()
    return true
  }

  recordSuccess(id: string, after?: UiNode): void {
    const skill = this.skills.find(s => s.id === id)
    if (!skill) return
    if (after) skill.postTokens = tokensOf(after)
    skill.uses = (skill.uses ?? 0) + 1
    skill.successes = (skill.successes ?? 0) + 1
    skill.consecutiveFailures = 0
    skill.quarantined = false
    skill.updatedAt = new Date().toISOString()
    this.persist()
  }

  recordFailure(id: string): void {
    const skill = this.skills.find(s => s.id === id)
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
