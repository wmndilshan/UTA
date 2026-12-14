import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { flatten, isCanvasScreen, resolveQuery } from "@uta/core"
import {
  AdbRecovery,
  classifyAndroidLogLine,
  findDialogDismissButton,
  keyguardShowing,
  parseBounds,
  parseOrientation,
  partitionAndroidSignals,
  isWakefulnessAwake,
  parseUiAutomatorDump,
  quoteForDeviceShell,
  roleForClass,
  sameAndroidIdentity,
} from "../src"
import type { UiNode } from "@uta/core"

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/android/${name}`, import.meta.url)), "utf8")

describe("uiautomator dump parsing (real device fixtures)", () => {
  it("strips the trailing banner and maps the Settings home screen", () => {
    const dump = fixture("settings-home-dump.txt")
    const { root, packages, nodeCount } = parseUiAutomatorDump(dump)
    expect(packages).toContain("com.android.settings")
    expect(nodeCount).toBeGreaterThan(10)
    const display = resolveQuery(root, { text: "Display" })
    expect(display.ok).toBe(true)
    if (display.ok) expect(display.node.bounds!.width).toBeGreaterThan(0)
  })

  it("maps switches with checked state from the developer options screen", () => {
    const { root } = parseUiAutomatorDump(fixture("settings-dump.txt"))
    const switches = flatten(root).filter(node => node.role === "switch")
    expect(switches.length).toBeGreaterThan(0)
    expect(switches.every(node => typeof node.checked === "boolean")).toBe(true)
  })

  it("decodes numeric character references in labels (emoji)", () => {
    const dump = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node class="android.widget.Button" text="" content-desc="&#129402;&#128557;Sad &amp; slow" clickable="true" enabled="true" bounds="[0,0][10,10]" /></hierarchy>`
    expect(flatten(parseUiAutomatorDump(dump).root).find(node => node.role === "button")?.name).toBe("🥺😭Sad & slow")
  })

  it("tells canvas screens (a game behind an ad banner) from normal ones", () => {
    expect(isCanvasScreen(parseUiAutomatorDump(fixture("omi-lobby-dump.txt")).root)).toBe(true)
    expect(isCanvasScreen(parseUiAutomatorDump(fixture("settings-home-dump.txt")).root)).toBe(false)
    expect(isCanvasScreen(parseUiAutomatorDump(fixture("settings-dump.txt")).root)).toBe(false)
  })

  it("parses bounds and roles", () => {
    expect(parseBounds("[0,72][720,1372]")).toEqual({ x: 0, y: 72, width: 720, height: 1300 })
    expect(roleForClass("android.widget.EditText", false)).toBe("textbox")
    expect(roleForClass("android.widget.TextView", true)).toBe("button")
    expect(roleForClass("android.widget.Switch", false)).toBe("switch")
  })

  it("quotes device-shell arguments", () => {
    expect(quoteForDeviceShell("tap")).toBe("tap")
    expect(quoteForDeviceShell("it's a%stest")).toBe(`'it'\\''s a%stest'`)
  })
})

describe("dialog dismissal", () => {
  const box = { x: 0, y: 0, width: 100, height: 40 }
  const node = (id: string, extra: Partial<UiNode>): UiNode => ({ id, role: "generic", enabled: true, children: [], ...extra })
  const upsell = node("r", { children: [
    node("panel", { testId: "com.google.android.youtube:id/parentPanel", children: [
      node("close", { role: "button", name: "Close", clickable: true, bounds: box }),
      node("try", { role: "button", name: "Try 1 month", clickable: true, bounds: box }),
    ] }),
  ] })

  it("picks the dismissive button of a real dialog, never the upsell", () => {
    expect(findDialogDismissButton(upsell)?.id).toBe("close")
  })

  it("does nothing outside a dialog, even when a Cancel button exists", () => {
    const form = node("r", { children: [node("cancel", { role: "button", name: "Cancel", clickable: true, bounds: box })] })
    expect(findDialogDismissButton(form)).toBeUndefined()
  })

  it("does nothing when the dialog only offers non-dismissive choices", () => {
    const consent = node("r", { children: [node("p", { testId: "android:id/buttonPanel", children: [node("ok", { role: "button", name: "OK", clickable: true, bounds: box })] })] })
    expect(findDialogDismissButton(consent)).toBeUndefined()
  })
})

describe("lock screen detection across Android versions", () => {
  it("reads Android 9 (Huawei) output", () => {
    expect(keyguardShowing("    mStatusBar=Window{63fe483 u0 StatusBar} isStatusBarKeyguard=true\n    mTopIsFullscreen=false mKeyguardOccluded=false")).toBe(true)
    expect(keyguardShowing("    mShowingDream=false mDreamingLockscreen=true mDreamingSleepToken=null\n    isStatusBarKeyguard=false")).toBe(false)
  })

  it("reads Android 14 (TECNO) output", () => {
    const unlocked = "    mKeyguardOccluded=false\n    KeyguardServiceDelegate\n      showing=false\n      occluded=false\n    isKeyguardShowing=false\n        mIsShowing=false"
    expect(keyguardShowing(unlocked)).toBe(false)
    expect(keyguardShowing(unlocked.replace(/showing=false/g, "showing=true").replace("isKeyguardShowing=false", "isKeyguardShowing=true").replace("mIsShowing=false", "mIsShowing=true"))).toBe(true)
  })

  it("treats an occluded keyguard (an app shown over it) as unlocked for the app", () => {
    expect(keyguardShowing("isKeyguardShowing=true\n      occluded=true")).toBe(false)
  })
})

describe("android crash vs ANR signal split", () => {
  it("classifies FATAL / Process lines as crashes and ANR lines as anrs", () => {
    expect(classifyAndroidLogLine("11-08 12:00:01.000  123  456 E AndroidRuntime: FATAL EXCEPTION: main")).toBe("crash")
    expect(classifyAndroidLogLine("11-08 12:00:01.001  123  456 E AndroidRuntime: Process: com.example.app, PID: 123")).toBe("crash")
    expect(classifyAndroidLogLine("11-08 12:00:02.000  1000  1000 E ActivityManager: ANR in com.example.app")).toBe("anr")
    expect(classifyAndroidLogLine("random info line")).toBe(null)
  })

  it("partitions package-scoped lines into crashes and anrs", () => {
    const lines = [
      "FATAL EXCEPTION: main",
      "Process: com.example.app, PID: 9",
      "ANR in com.example.app (com.example.app/.Main)",
      "ANR in com.other.app",
      "Process: com.other.app, PID: 1",
    ]
    expect(partitionAndroidSignals(lines, "com.example.app")).toEqual({
      crashes: ["Process: com.example.app, PID: 9"],
      anrs: ["ANR in com.example.app (com.example.app/.Main)"],
    })
  })
})

describe("adb recovery throttle", () => {
  it("detects transport errors and throttles restarts", () => {
    AdbRecovery.resetForTests()
    expect(AdbRecovery.isTransportError("device 'ABC' not found")).toBe(true)
    expect(AdbRecovery.isTransportError("device offline")).toBe(true)
    expect(AdbRecovery.isTransportError("permission denied")).toBe(false)
    const t0 = AdbRecovery.RESTART_INTERVAL_MS + 1
    expect(AdbRecovery.mayRestart(t0)).toBe(true)
    AdbRecovery.markRestarted(t0)
    expect(AdbRecovery.mayRestart(t0 + AdbRecovery.RESTART_INTERVAL_MS - 1)).toBe(false)
    expect(AdbRecovery.mayRestart(t0 + AdbRecovery.RESTART_INTERVAL_MS)).toBe(true)
  })
})

describe("sameAndroidIdentity", () => {
  const el = (id: string, extra: Partial<UiNode>): UiNode => ({ id, role: "generic", enabled: true, children: [], ...extra })
  it("matches across dumps by testId or role+label, not ephemeral ids", () => {
    const a = el("e1", { role: "button", name: "Display & Brightness", testId: "com.android.settings:id/display" })
    const b = el("e99", { role: "button", name: "Display & Brightness", testId: "com.android.settings:id/display" })
    const c = el("e2", { role: "text", name: "Display & Brightness" })
    expect(sameAndroidIdentity(a, b)).toBe(true)
    expect(sameAndroidIdentity(a, c)).toBe(false)
    expect(sameAndroidIdentity(
      el("a", { role: "text", name: "My Phone" }),
      el("b", { role: "text", name: "My Phone" }),
    )).toBe(true)
  })
})

describe("orientation and wakefulness detection", () => {
  it("parses portrait and landscape from dumpsys display / window", () => {
    expect(parseOrientation("mCurrentRotation=ROTATION_0")).toBe("portrait")
    expect(parseOrientation("mCurrentRotation=ROTATION_90")).toBe("landscape")
    expect(parseOrientation("SurfaceOrientation: 1")).toBe("landscape")
    expect(parseOrientation("SurfaceOrientation: 0")).toBe("portrait")
    expect(parseOrientation("init=1080x2400 420dpi cur=2400x1080")).toBe("landscape")
    expect(parseOrientation("init=1080x2400 420dpi cur=1080x2400")).toBe("portrait")
  })

  it("falls back to wm size aspect ratio when dumpsys rotation is omitted", () => {
    expect(parseOrientation("", "Physical size: 1080x2400")).toBe("portrait")
    expect(parseOrientation("", "Physical size: 2560x1600")).toBe("landscape")
  })

  it("checks wakefulness status accurately", () => {
    expect(isWakefulnessAwake("mWakefulness=Awake\nDisplay Power: state=ON")).toBe(true)
    expect(isWakefulnessAwake("mWakefulness=Asleep")).toBe(false)
    expect(isWakefulnessAwake("mWakefulness=Dozing")).toBe(false)
    expect(isWakefulnessAwake("mWakefulness=Dreaming")).toBe(false)
  })
})
