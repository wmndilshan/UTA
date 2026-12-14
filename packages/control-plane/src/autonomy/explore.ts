import {
  evaluateAssertion,
  flatten,
  isDestructiveLabel,
  labelOf,
  screenSimilarity,
  TestCase,
  type DeviceDriver,
  type ElementQuery,
  type Observation,
  type TestCaseInput,
  type UiNode,
} from "@uta/core"
import { stableQuery } from "../planning/planner"

export interface WhiteboxGuidance {
  routes?: { path: string }[]
  screenNames?: string[]
  preferredLabels?: string[]
}

export interface ExploreOptions {
  maxActions?: number
  maxDepth?: number
  /** Only tap elements whose label matches (case-insensitive substring). */
  include?: string[]
  /** Never tap elements whose label matches. */
  exclude?: string[]
  onEvent?: (message: string) => void
  whitebox?: WhiteboxGuidance
}

export interface ExploredScreen {
  signature: string
  title: string
  via: string
  location?: string
  nodeCount: number
  issues: string[]
  /** Set when the entry point opened a different app (e.g. a vendor system manager). */
  leftApp?: string
  isCycle?: boolean
  depth?: number
}

export interface ExploreReport {
  start: ExploredScreen
  screens: ExploredScreen[]
  skipped: string[]
  cases: TestCase[]
}

/** Roles that open things rather than change state. Toggles, fields and sliders are never touched. */
const SAFE_ROLES = new Set(["button", "link", "tab", "menuitem", "listitem", "text", "img", "generic"])
const NEVER = /\b(send|submit|save|apply|confirm|ok|allow|accept|agree|buy|call|share|post|publish|connect|pair|sync|backup|restore|download|upload|sign in|log in|continue)\b/i

function titleOf(observation: Observation): string {
  const nodes = flatten(observation.root)
  // Android has no heading role: the first plain text (not the "Navigate up" button) is the title.
  const node = nodes.find(candidate => candidate.role === "heading" && labelOf(candidate))
    ?? nodes.find(candidate => candidate.role === "text" && labelOf(candidate))
    ?? nodes.find(candidate => labelOf(candidate))
  return (node && labelOf(node)) || observation.app.title || observation.app.location || "(untitled)"
}

/** First text node inside each clickable container (Android settings rows, list cells); subtitles are skipped. */
function textInClickable(root: UiNode): Set<string> {
  const ids = new Set<string>()
  const rowsWithText = new Set<string>()
  const walk = (node: UiNode, row: string | undefined) => {
    if (row && node.role === "text" && labelOf(node) && !rowsWithText.has(row)) {
      ids.add(node.id)
      rowsWithText.add(row)
    }
    node.children.forEach(child => walk(child, node.clickable ? node.id : row))
  }
  walk(root, undefined)
  return ids
}

function candidates(observation: Observation, options: ExploreOptions): { node: UiNode; label: string }[] {
  const seen = new Set<string>()
  const out: { node: UiNode; label: string }[] = []
  const inRow = textInClickable(observation.root)
  for (const node of flatten(observation.root)) {
    const label = labelOf(node).trim()
    if (!label || label.length > 60 || seen.has(label.toLowerCase())) continue
    const tappable = node.clickable || ["button", "link", "tab", "menuitem"].includes(node.role)
    if (!(tappable || inRow.has(node.id)) || !SAFE_ROLES.has(node.role) || !node.enabled || !node.bounds) continue
    // Links only navigate; the submit-word filter is for buttons that act.
    if (isDestructiveLabel(label) || (node.role !== "link" && NEVER.test(label))) continue
    if (options.exclude?.some(word => label.toLowerCase().includes(word.toLowerCase()))) continue
    if (options.include?.length && !options.include.some(word => label.toLowerCase().includes(word.toLowerCase()))) continue
    seen.add(label.toLowerCase())
    out.push({ node, label })
  }
  return out
}

/**
 * Multi-step autonomous explorer with frontier tracking and cycle detection.
 * Explores safe candidate actions up to maxDepth and maxActions, recording newly
 * visited screens and generating replayable multi-step test cases.
 */
export async function exploreApp(driver: DeviceDriver, options: ExploreOptions = {}): Promise<ExploreReport> {
  const maxActions = options.maxActions ?? 8
  const maxDepth = options.maxDepth ?? 1
  const log = options.onEvent ?? (() => undefined)
  await driver.perform({ type: "launchApp", reset: false })
  let home = await driver.observe()
  if (home.app.blocker) throw new Error(`${home.app.blocker}; unlock the device and keep the screen on, then retry`)
  const startObservation = home
  const start: ExploredScreen = { signature: home.signature, title: titleOf(home), via: "launch", location: home.app.location, nodeCount: home.nodeCount, issues: [] }
  const screens: ExploredScreen[] = []
  const skipped: string[] = []
  const cases: TestCaseInput[] = []
  const visitedSignatures = new Set<string>([home.signature])
  let actionsExecuted = 0

  interface PathStep {
    label: string
    query: ElementQuery
  }

  async function exploreLevel(current: Observation, path: PathStep[], depth: number): Promise<Observation> {
    if (depth > maxDepth || actionsExecuted >= maxActions) return current
    const cand = candidates(current, options)
    if (options.whitebox?.preferredLabels?.length) {
      const prefs = options.whitebox.preferredLabels.map(l => l.toLowerCase())
      cand.sort((a, b) => {
        const aPref = prefs.some(p => a.label.toLowerCase().includes(p))
        const bPref = prefs.some(p => b.label.toLowerCase().includes(p))
        return (bPref ? 1 : 0) - (aPref ? 1 : 0)
      })
    }

    log(`screen "${titleOf(current)}" (depth ${depth}): ${cand.length} safe candidates`)

    let levelObs = current
    for (const { label } of cand) {
      if (actionsExecuted >= maxActions) break

      const target = candidates(levelObs, options).find(c => c.label === label)
      if (!target) {
        skipped.push(`${label}: not visible on return`)
        continue
      }
      const query = stableQuery(target.node) ?? { text: label }
      actionsExecuted++
      const tapped = await driver.perform({ type: "tap", target: { snapshotId: levelObs.snapshotId, elementId: target.node.id } })
      if (!tapped.ok) {
        skipped.push(`${label}: ${tapped.failure?.message}`)
        levelObs = await driver.observe()
        continue
      }

      const opened = await driver.observe()
      const issues = (["notBlank", "noCrash"] as const)
        .map(kind => evaluateAssertion(kind === "notBlank" ? { kind, minNodes: 3 } : { kind }, opened))
        .filter(result => result.status === "fail")
        .map(result => `${result.assertion.kind}: ${result.detail}`)

      const leftApp = !opened.app.foreground && !opened.app.blocker ? opened.app.location ?? "another app" : undefined
      if (opened.app.blocker) issues.push(`blocked: ${opened.app.blocker}`)

      const moved = screenSimilarity(levelObs.root, opened.root) < 0.9
      const isCycle = visitedSignatures.has(opened.signature)
      const currentPath = [...path, { label, query }]

      const screen: ExploredScreen = {
        signature: opened.signature,
        title: titleOf(opened),
        via: currentPath.map(p => p.label).join(" → "),
        location: opened.app.location,
        nodeCount: opened.nodeCount,
        issues,
        depth,
        ...(leftApp ? { leftApp } : {}),
        ...(isCycle ? { isCycle: true } : {}),
      }

      if (moved || issues.length) screens.push(screen)
      log(`${currentPath.map(p => p.label).join(" → ")} → "${screen.title}"${moved ? "" : " (same screen)"}${leftApp ? ` (opened ${leftApp})` : ""}${isCycle ? " (cycle detected)" : ""}${issues.length ? ` ISSUES: ${issues.join("; ")}` : ""}`)

      if (moved && issues.length === 0 && !leftApp) {
        if (!isCycle) {
          visitedSignatures.add(opened.signature)
          const heading = flatten(opened.root).find(node => node.role === "heading" && node.name)?.name ?? (screen.title !== "(untitled)" ? screen.title : undefined)

          cases.push({
            key: `EXPLORE-${String(cases.length + 1).padStart(2, "0")}`,
            title: currentPath.length === 1 ? `Open "${label}" from the start screen` : `Navigate to "${screen.title}" via ${currentPath.map(p => p.label).join(" → ")}`,
            platforms: [driver.platform],
            tags: ["smoke", "explored"],
            setup: { launch: true },
            steps: currentPath.map((step, idx) => ({
              action: `Tap "${step.label}"`,
              do: { type: "tap", target: step.query },
              expect: idx === currentPath.length - 1
                ? [{ kind: "notBlank", minNodes: 3 }, { kind: "appInForeground" }, ...(heading ? [{ kind: "textContains" as const, text: heading }] : [])]
                : [{ kind: "notBlank", minNodes: 3 }, { kind: "appInForeground" }],
            })),
            invariants: [{ kind: "noCrash" }],
            source: "explore",
          })

          if (depth < maxDepth && actionsExecuted < maxActions) {
            await exploreLevel(opened, currentPath, depth + 1)
          }
        }
      }

      if (moved) {
        await driver.perform({ type: "back" })
        levelObs = await driver.observe()
        if (screenSimilarity(levelObs.root, current.root) < 0.6) {
          levelObs = await realign(driver, startObservation, path)
        }
      } else {
        levelObs = opened
      }
    }
    return levelObs
  }

  await exploreLevel(home, [], 1)
  return { start, screens, skipped, cases: cases.map(testCase => TestCase.parse(testCase)) }
}

async function realign(driver: DeviceDriver, start: Observation, path: { label: string; query: ElementQuery }[]): Promise<Observation> {
  await driver.perform({ type: "terminateApp" }).catch(() => undefined)
  await driver.perform({ type: "launchApp", reset: false })
  let obs = await driver.observe()
  for (const step of path) {
    const target = candidates(obs, {}).find(c => c.label === step.label)
    if (!target) break
    await driver.perform({ type: "tap", target: { snapshotId: obs.snapshotId, elementId: target.node.id } })
    obs = await driver.observe()
  }
  return obs
}
