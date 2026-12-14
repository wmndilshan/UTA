import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { ACTION_TYPES, resolveQuery } from "@uta/core"
import { IdbDriver, mapDescribeAll, MockIdbClient, IDBRecovery, type IdbElement } from "../src"

describe("iOS adapter (idb placeholder)", () => {
  const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" })

  it("declares every action FAIL_CLOSED or NOT_SUPPORTED", () => {
    const matrix = driver.capabilities()
    for (const type of ACTION_TYPES) expect(["FAIL_CLOSED", "NOT_SUPPORTED"]).toContain(matrix.actions[type])
    expect(matrix.observe).toBe("FAIL_CLOSED")
    for (const type of ["goForward", "reload", "openTab", "closeTab"] as const) {
      expect(matrix.actions[type]).toBe("NOT_SUPPORTED")
    }
  })

  it("refuses to start or act", async () => {
    await expect(driver.start()).rejects.toThrow(/FAIL_CLOSED/)
    expect(await driver.perform({ type: "back" })).toMatchObject({ ok: false, failure: { kind: "unsupported" } })
  })

  it("maps describe-all output onto UiNode", () => {
    const elements = JSON.parse(readFileSync(fileURLToPath(new URL("../../../fixtures/ios/describe-all.json", import.meta.url)), "utf8")) as IdbElement[]
    const { root } = mapDescribeAll(elements)
    expect(resolveQuery(root, { testId: "sign_in" })).toMatchObject({ ok: true, node: { role: "button", name: "Sign in" } })
    expect(resolveQuery(root, { role: "switch", name: "Remember me" })).toMatchObject({ ok: true, node: { checked: true } })
    expect(resolveQuery(root, { role: "textbox", text: "email" }).ok).toBe(true)
  })

  it("verifies MockIdbClient protocol contract commands", async () => {
    const mock = new MockIdbClient()
    mock.elements = [{ type: "Button", AXLabel: "Checkout", frame: { x: 10, y: 20, width: 100, height: 40 } }]
    mock.apps = [{ bundle_id: "com.example.shop", process_state: "Running" }]

    await mock.connect("UDID-123")
    await mock.launch("UDID-123", "com.example.shop")
    await mock.tap("UDID-123", 50, 100)
    await mock.text("UDID-123", "coupon2026")
    await mock.swipe("UDID-123", { x: 100, y: 500 }, { x: 100, y: 100 })
    const apps = await mock.listApps("UDID-123")
    const elems = await mock.describeAll("UDID-123")

    expect(apps[0]?.bundle_id).toBe("com.example.shop")
    expect(elems[0]?.AXLabel).toBe("Checkout")
    expect(mock.history.map(h => h.method)).toEqual([
      "connect",
      "launch",
      "tap",
      "text",
      "swipe",
      "listApps",
      "describeAll",
    ])
  })

  it("executes driver lifecycle, observation, tap, and typing when IdbClient is injected", async () => {
    const mock = new MockIdbClient()
    mock.elements = [
      { type: "Button", AXLabel: "Sign in", frame: { x: 50, y: 100, width: 200, height: 40 } },
      { type: "TextField", AXLabel: "Email", frame: { x: 50, y: 160, width: 200, height: 40 } },
    ]
    mock.apps = [{ bundle_id: "com.example.shop", process_state: "Running" }]

    const activeDriver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, mock, { udid: "SIM-UDID-99" })
    expect(activeDriver.capabilities().actions.tap).toBe("IMPLEMENTED")
    expect(activeDriver.capabilities().observe).toBe("IMPLEMENTED")

    await activeDriver.start()
    const obs = await activeDriver.observe()
    expect(obs.root.children.length).toBe(2)
    const buttonNode = obs.root.children[0]!

    // Tap button -> translated to centerOf({x:50, y:100, w:200, h:40}) = (150, 120)
    const tapRes = await activeDriver.perform({
      type: "tap",
      target: { snapshotId: obs.snapshotId, elementId: buttonNode.id },
    })
    expect(tapRes).toMatchObject({ ok: true })

    const lastTap = mock.history.find(h => h.method === "tap")
    expect(lastTap?.args).toEqual(["SIM-UDID-99", 150, 120])

    await activeDriver.stop()
    const lastTerm = mock.history.find(h => h.method === "terminate")
    expect(lastTerm?.args).toEqual(["SIM-UDID-99", "com.example.shop"])
  })

  it("handles pressKey with repeat sequence in IdbDriver", async () => {
    const mock = new MockIdbClient()
    const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, mock, { udid: "SIM-UDID-99" })
    const res = await driver.perform({ type: "pressKey", key: "Enter", repeat: 2 })
    expect(res).toMatchObject({ ok: true })
    const keySeqs = mock.history.filter(h => h.method === "keySequence")
    expect(keySeqs.length).toBe(2)
    expect(keySeqs[0]?.args).toEqual(["SIM-UDID-99", [40]])
  })

  it("manages IDBRecovery and distinguishes read-only commands for safe retry", () => {
    expect(IDBRecovery.isReadOnly("ui describe-all")).toBe(true)
    expect(IDBRecovery.isReadOnly("screenshot")).toBe(true)
    expect(IDBRecovery.isReadOnly("ui tap")).toBe(false)
    expect(IDBRecovery.isReadOnly("launch")).toBe(false)

    // clearStaleLock returns false when file does not exist
    expect(IDBRecovery.clearStaleLock("/tmp/nonexistent-idb-dir")).toBe(false)
  })

  it("supports simulator lifecycle and target listing on MockIdbClient", async () => {
    const mock = new MockIdbClient()
    mock.targets = [{ udid: "SIM-1", name: "iPhone 15", state: "Booted", target_type: "simulator" }]

    await mock.bootSimulator("SIM-1")
    await mock.shutdownSimulator("SIM-1")
    const targets = await mock.listTargets()

    expect(targets).toHaveLength(1)
    expect(targets[0]?.name).toBe("iPhone 15")
    expect(mock.history.map(h => h.method)).toEqual(["bootSimulator", "shutdownSimulator", "listTargets"])
  })
})
