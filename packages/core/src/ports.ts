import type { Action, ActionResult } from "./action"
import type { CapabilityMatrix } from "./capability"
import type { Platform } from "./platform"
import type { Risk } from "./policy"
import type { ArtifactRef, AppState, Observation } from "./ui"

/**
 * The one port every platform adapter implements (≈ iOS DeviceDriver).
 * Actions name elements by snapshot + element id; a driver must reject an action
 * whose snapshot is not its latest observation.
 */
export interface DeviceDriver {
  readonly platform: Platform
  capabilities(): CapabilityMatrix
  start(): Promise<void>
  stop(): Promise<ArtifactRef[]>
  observe(options?: { screenshot?: boolean }): Promise<Observation>
  perform(action: Action): Promise<ActionResult>
  screenshot(): Promise<Buffer>
  appState(): Promise<AppState>
  /**
   * Set-of-marks screenshot of the latest snapshot: numbered boxes over visible,
   * uncovered interactive elements, with the mark → element id map. Optional; used
   * to ground a vision model's choice in what is actually on screen.
   */
  groundedScreenshot?(): Promise<GroundedScreenshot>
}

export interface GroundedScreenshot {
  snapshotId: string
  image: Buffer
  marks: { mark: number; elementId: string }[]
}

export interface ArtifactStore {
  put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef>
  /** Where a driver may write files it produces itself (traces, videos). */
  pathFor(name: string): string
}

export type HumanRequest =
  | { kind: "approval"; stepIndex: number; description: string; action: string; risk: Risk; screenshotPath?: string }
  | { kind: "humanAction"; stepIndex: number; actionKind: string; instructions: string }
  | { kind: "guidance"; stepIndex: number; description: string; problem: string; screen: string }
  | { kind: "reviewCases"; cases: { key: string; title: string; steps: string[] }[] }
  | {
      kind: "targetSelection"
      stepIndex: number
      description: string
      querySummary: string
      /** Grounded candidates for the human to choose among. */
      candidates: Array<{
        elementId: string
        role: string
        name: string
        container?: string
        testId?: string
      }>
      screenshotPath?: string
    }

export type HumanResponse =
  | { kind: "approval"; decision: "approve" | "reject" | "edit"; note?: string; editedAction?: unknown }
  | { kind: "humanAction"; done: boolean; note?: string }
  | { kind: "guidance"; text: string; skip?: boolean; abort?: boolean }
  | { kind: "reviewCases"; approvedKeys: string[] }
  | { kind: "targetSelection"; selectedElementId?: string; skip?: boolean }

/** Answers interrupts. CLI prompts, the HTTP server and MCP each provide one. */
export interface HumanChannel {
  ask(request: HumanRequest): Promise<HumanResponse>
}

/**
 * Controller input state for autonomous game-playtesting (analog sticks and gamepad buttons).
 */
export interface GamepadState {
  buttons: Record<string, boolean>
  axes: {
    leftStick: { x: number; y: number }
    rightStick: { x: number; y: number }
  }
}

/**
 * Extension of DeviceDriver for autonomous game testing (Godot, Unity, GameDriver).
 * Adds frame-stepping, continuous controller input injection, and internal game state access.
 */
export interface GameDriver extends DeviceDriver {
  stepFrames(count: number): Promise<void>
  injectInput(gamepad: Partial<GamepadState>): Promise<void>
  readGameState<T = unknown>(): Promise<T>
}
