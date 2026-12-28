import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { ACTION_TYPES, resolveQuery } from "@uta/core"
import { CliIdbClient, IdbDriver, idbClientForHost, mapDescribeAll, MockIdbClient, IDBRecovery, type IdbElement } from "../src"
import { tempDir } from "../../tools/test/tempDir"

const FRAME = { x: 10, y: 20, width: 100, height: 40 }

describe("iOS adapter (idb)", () => {
  const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" })

  it("declares every action FAIL_CLOSED or NOT_SUPPORTED", () => {
    const matrix = driver.capabilities()
    for (const type of ACTION_TYPES) expect(["FAIL_CLOSED", "NOT_SUPPORTED"]).toContain(matrix.actions[type])
    expect(matrix.observe).toBe("FAIL_CLOSED")
    for (const type of ["goForward", "reload", "openTab", "closeTab"] as const) {
      expect(matrix.actions[type]).toBe("NOT_SUPPORTED")
    }
  })

  it("claims only the actions it carries out once a client is injected", () => {
    const live = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, new MockIdbClient()).capabilities()
    for (const type of ["back", "drag", "evaluateScript", "navigate", "hideKeyboard", "selectOption"] as const) {
      expect(live.actions[type]).toBe("NOT_SUPPORTED")
    }
    for (const type of ["tap", "typeText", "waitFor", "openDeepLink", "launchApp", "pressKey"] as const) {
      expect(live.actions[type]).toBe("IMPLEMENTED")
    }
    // Observations always carry empty signals: there is no log feed to offer.
    expect(live.logs).toBe("NOT_SUPPORTED")
  })

  it("refuses to start or act, and says what is missing", async () => {
    await expect(driver.start()).rejects.toThrow(/needs macOS with facebook idb/)
    expect(await driver.perform({ type: "back" })).toMatchObject({ ok: false, failure: { kind: "unsupported" } })
  })

  it("only hands out a live idb client where idb can run", () => {
    const bin = tempDir("uta-idb-bin-")
    expect(idbClientForHost({ PATH: bin }, "linux")).toBeUndefined()
    expect(idbClientForHost({ PATH: bin }, "darwin")).toBeUndefined()
    writeFileSync(join(bin, "idb"), "#!/bin/sh\n")
    chmodSync(join(bin, "idb"), 0o755)
    expect(idbClientForHost({ PATH: ["/nonexistent", bin].join(delimiter) }, "darwin")).toBeInstanceOf(CliIdbClient)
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

  it("sends named keys as HID codes and refuses the keys idb cannot send", async () => {
    const mock = new MockIdbClient()
    const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, mock, { udid: "SIM-1" })

    expect(await driver.perform({ type: "pressKey", key: "Escape" })).toMatchObject({ ok: true })
    expect(await driver.perform({ type: "pressKey", key: "Tab" })).toMatchObject({ ok: true })
    expect(await driver.perform({ type: "pressKey", key: "?" })).toMatchObject({ ok: true })
    expect(mock.history.filter(h => h.method === "keySequence").map(h => h.args[1])).toEqual([[41], [43]])
    expect(mock.history.filter(h => h.method === "text").map(h => h.args[1])).toEqual(["?"])

    // "Back" has no idb equivalent: refused, never typed into the focused field as the word "Back".
    expect(await driver.perform({ type: "pressKey", key: "Back" })).toMatchObject({ ok: false, failure: { kind: "unsupported" } })
    expect(mock.history.filter(h => h.method === "text")).toHaveLength(1)
  })

  it("opens deep links through idb open", async () => {
    const mock = new MockIdbClient()
    const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, mock, { udid: "SIM-1" })

    expect(await driver.perform({ type: "openDeepLink", url: "shop://product/42" })).toMatchObject({ ok: true })
    expect(mock.history.at(-1)).toEqual({ method: "openUrl", args: ["SIM-1", "shop://product/42"] })

    // A client without openUrl fails honestly instead of pretending.
    const legacy = new Proxy(new MockIdbClient(), {
      get: (target, key) => (key === "openUrl" ? undefined : Reflect.get(target, key)),
    })
    const limited = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, legacy, { udid: "SIM-1" })
    expect(await limited.perform({ type: "openDeepLink", url: "shop://product/42" })).toMatchObject({ ok: false, failure: { kind: "unsupported" } })
  })

  it.runIf(process.platform !== "win32")("passes the deep link to idb as one argument, never through a shell", async () => {
    // Windows cannot execFile a POSIX shebang script; the argument-vector guarantee is POSIX-only.
    const dir = tempDir("uta-idb-fake-")
    const out = join(dir, "args.txt")
    writeFileSync(join(dir, "idb"), `#!/bin/sh\nprintf '%s\\n' "$@" > '${out}'\n`)
    chmodSync(join(dir, "idb"), 0o755)

    await new CliIdbClient(join(dir, "idb")).openUrl("SIM-1", "shop://p/1?note=hi there;rm -rf /")

    expect(readFileSync(out, "utf8").split("\n").filter(Boolean)).toEqual(["open", "--udid", "SIM-1", "shop://p/1?note=hi there;rm -rf /"])
  })

  it("waits for text by polling the accessibility tree", async () => {
    const mock = new MockIdbClient()
    const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, mock, { udid: "SIM-1" })

    mock.elements = [{ type: "StaticText", AXLabel: "Order placed", frame: FRAME }]
    expect(await driver.perform({ type: "waitFor", text: "order placed" })).toMatchObject({ ok: true })
    expect(await driver.perform({ type: "waitFor", text: "Order placed", state: "hidden", timeoutMs: 100 })).toMatchObject({ ok: false, failure: { kind: "timeout" } })

    mock.elements = []
    expect(await driver.perform({ type: "waitFor", text: "Order placed", timeoutMs: 100 })).toMatchObject({ ok: false, failure: { kind: "timeout" } })
    expect(await driver.perform({ type: "waitFor", text: "Order placed", state: "hidden", timeoutMs: 100 })).toMatchObject({ ok: true })

    expect(await driver.perform({ type: "waitFor", text: "x", urlContains: "/done" })).toMatchObject({ ok: false, failure: { kind: "unsupported" } })
    expect(await driver.perform({ type: "waitFor" })).toMatchObject({ ok: false, failure: { kind: "driver_error" } })
  })

  it("waits for a target element without disturbing the latest snapshot", async () => {
    const mock = new MockIdbClient()
    const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, mock, { udid: "SIM-1" })
    const submit = () => [{ type: "Button", AXLabel: "Submit", frame: FRAME }]

    mock.elements = submit()
    const obs = await driver.observe()
    const target = { snapshotId: obs.snapshotId, elementId: obs.root.children[0]!.id }
    expect(await driver.perform({ type: "waitFor", target })).toMatchObject({ ok: true })

    mock.elements = []
    expect(await driver.perform({ type: "waitFor", target, state: "hidden", timeoutMs: 100 })).toMatchObject({ ok: true })

    // Callers hold refs into the snapshot taken before waitFor; it must still be the latest one.
    mock.elements = submit()
    expect(await driver.perform({ type: "tap", target })).toMatchObject({ ok: true })
  })

  it("cold-starts the app and refuses reset, which would need a reinstall", async () => {
    const mock = new MockIdbClient()
    const driver = new IdbDriver({ platform: "ios", bundleId: "com.example.shop" }, mock, { udid: "SIM-1" })

    expect(await driver.perform({ type: "launchApp", reset: true })).toMatchObject({ ok: false, failure: { kind: "unsupported" } })
    expect(mock.history).toHaveLength(0)

    expect(await driver.perform({ type: "launchApp", reset: false })).toMatchObject({ ok: true })
    expect(mock.history.map(h => h.method)).toEqual(["terminate", "launch"])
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
