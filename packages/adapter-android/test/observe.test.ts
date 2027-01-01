import { afterEach, describe, expect, it, vi } from "vitest"
import { AdbClient } from "../src/AdbClient"
import { AndroidDriver } from "../src/AndroidDriver"
import { ScreenReader } from "../src/screenReader"

const PACKAGE = "com.example.app"
const TREE = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="Offers" resource-id="" class="android.widget.TextView" package="${PACKAGE}" content-desc="" clickable="true" enabled="true" bounds="[0,0][720,100]" /></hierarchy>`
const state = (lines: string) => `${TREE}\nUI hierchary dumped to: /dev/tty\n\n==UTA-STATE==\n${lines}`
const RESUMED = `topResumedActivity=ActivityRecord{1 u0 ${PACKAGE}/.MainActivity t1}`

async function observe(reply: string, screen?: string) {
  const client = new AdbClient("fake")
  const shell = vi.spyOn(client, "shell").mockResolvedValue("mWakefulness=Awake\nmDreamingLockscreen=false\nisKeyguardShowing=true")
  const execOut = vi.spyOn(client, "execOut").mockResolvedValue(Buffer.from(reply))
  const close = vi.fn(async () => undefined)
  const open = vi.spyOn(ScreenReader, "open")
  if (screen === undefined) open.mockRejectedValue(new Error("no helper on this phone"))
  else open.mockResolvedValue({ read: async () => screen, close } as never)
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  vi.spyOn(AdbClient, "connect").mockResolvedValue(client)
  const driver = new AndroidDriver({ platform: "android", packageName: PACKAGE } as never, { put: async () => ({}) } as never, { keepAwake: false })
  await driver.start()
  shell.mockClear()
  execOut.mockClear()
  return { observation: await driver.observe(), close, script: () => String(execOut.mock.calls[0]?.[0]), calls: () => shell.mock.calls.length + execOut.mock.calls.length }
}

describe("one observation", () => {
  afterEach(() => vi.restoreAllMocks())

  it("reads tree, foreground app and crashes in a single adb call", async () => {
    const { observation, calls } = await observe(state(`mWakefulness=Awake\nisKeyguardShowing=false\n${RESUMED}\n01-01 E AndroidRuntime: Process: ${PACKAGE}, PID: 7`))
    expect(calls()).toBe(1)
    expect(observation.app).toMatchObject({ foreground: true, location: `${PACKAGE}/.MainActivity` })
    expect(observation.signals.crashes).toHaveLength(1)
  })

  it.each([["isKeyguardShowing=true", "Awake", "device is locked"], ["showing=false", "Asleep", "device screen is off"]])("reports a blocked device (%s, %s)", async (keyguard, wake, blocker) => {
    const { observation } = await observe(state(`mWakefulness=${wake}\n${keyguard}\n${RESUMED}`))
    expect(observation.app).toMatchObject({ foreground: false, blocker })
  })

  it("asks adb only for the device state when the screen reader has the tree", async () => {
    const { observation, script, close } = await observe(`mWakefulness=Awake\n${RESUMED}`, TREE)
    expect(script()).not.toContain("uiautomator")
    expect(observation.app.foreground).toBe(true)
    expect(close).not.toHaveBeenCalled()
  })

  it("closes the screen reader before uiautomator, which cannot run beside it", async () => {
    const { observation, close } = await observe(state(`mWakefulness=Asleep\n${RESUMED}`), TREE)
    expect(close).toHaveBeenCalled()
    expect(observation.app.blocker).toBe("device screen is off")
  })

  it("asks separately, instead of assuming the app is in front, when the state is missing", async () => {
    const { observation, calls } = await observe(state(""))
    expect(calls()).toBeGreaterThan(1)
    expect(observation.app.blocker).toBe("device is locked")
  })
})
