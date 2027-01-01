/**
 * Execution-time read-only guard. Planning-time exclusion of write generators is not enough:
 * every driver.perform — generated cases, recovery, discovery, MCP device_act — must pass
 * through the same check when the objective forbids changing application state.
 */

import {
  fail,
  findNode,
  readOnlyDecision,
  type Action,
  type ActionResult,
  type AppState,
  type ArtifactRef,
  type CapabilityMatrix,
  type DeviceDriver,
  type GroundedScreenshot,
  type Observation,
  type Platform,
} from "@uta/core"

export function withReadOnlyGuard(driver: DeviceDriver): DeviceDriver {
  let last: Observation | undefined
  const guarded: DeviceDriver = {
    get platform(): Platform {
      return driver.platform
    },
    capabilities(): CapabilityMatrix {
      return driver.capabilities()
    },
    start(): Promise<void> {
      return driver.start()
    },
    stop(): Promise<ArtifactRef[]> {
      return driver.stop()
    },
    async observe(options?: { screenshot?: boolean }): Promise<Observation> {
      last = await driver.observe(options)
      return last
    },
    async perform(action: Action): Promise<ActionResult> {
      const observation = last ?? (await guarded.observe())
      const element = "target" in action && action.target ? findNode(observation.root, action.target.elementId) : undefined
      const decision = readOnlyDecision(action, element, observation)
      if (!decision.allow) return fail("denied", `read-only session refused ${action.type}: ${decision.reason}`)
      return driver.perform(action)
    },
    screenshot(): Promise<Buffer> {
      return driver.screenshot()
    },
    appState(): Promise<AppState> {
      return driver.appState()
    },
  }
  if (driver.groundedScreenshot) {
    guarded.groundedScreenshot = (): Promise<GroundedScreenshot> => driver.groundedScreenshot!()
  }
  // Web-only reading that is not part of the driver port; the gateway looks for it by name.
  for (const name of ["extractData", "detectCaptcha"]) {
    const read = (driver as unknown as Record<string, unknown>)[name]
    if (typeof read === "function") Object.assign(guarded, { [name]: read.bind(driver) })
  }
  return guarded
}
