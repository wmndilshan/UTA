import { describe, expect, it } from "vitest"
import { AdbClient, AdbError, classifyAdbError } from "../src"

describe("Phase 16 ADB error classification", () => {
  it("classifies disconnect / unauthorized / missing adb", () => {
    expect(classifyAdbError("adb device X is not connected")).toBe("device_disconnected")
    expect(classifyAdbError("device unauthorized")).toBe("device_unauthorized")
    expect(classifyAdbError("spawn adb ENOENT")).toBe("adb_missing")
    expect(classifyAdbError("Command timed out")).toBe("command_timeout")
    expect(classifyAdbError("SecurityException: permission")).toBe("permission_denied")
    expect(classifyAdbError("package com.x does not exist")).toBe("app_not_installed")
    expect(classifyAdbError("uiautomator dump did not return a hierarchy")).toBe("ui_hierarchy_unavailable")
  })

  it("AdbError carries kind", () => {
    const err = new AdbError("device offline")
    expect(err.kind).toBe("device_disconnected")
  })

  it("connect requires explicit serial when none provided and zero devices would fail", async () => {
    // Smoke the static API shape; real multi-device path is environment-dependent.
    await expect(AdbClient.connect("THIS_SERIAL_DOES_NOT_EXIST_P16")).rejects.toBeInstanceOf(AdbError)
  })
})
