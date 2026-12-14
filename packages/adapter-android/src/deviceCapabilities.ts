/**
 * Phase 16: probe real-device ADB capabilities without assuming OEM uniformity.
 */
import { AdbClient } from "./AdbClient"

export type DeviceCapabilityStatus = "SUPPORTED" | "PARTIAL" | "BLOCKED" | "UNAVAILABLE" | "UNVERIFIED"

export interface AndroidDeviceIdentity {
  serial: string
  state: string
  manufacturer?: string
  model?: string
  brand?: string
  androidVersion?: string
  sdkInt?: number
  displayWidth?: number
  displayHeight?: number
  densityDpi?: number
  orientation?: "portrait" | "landscape"
}

export interface AndroidDeviceCapabilities {
  identity: AndroidDeviceIdentity
  capabilities: Record<string, { status: DeviceCapabilityStatus; detail?: string }>
  probedAt: string
}

async function probe(
  client: AdbClient,
  name: string,
  fn: () => Promise<string | Buffer | void>,
): Promise<{ status: DeviceCapabilityStatus; detail?: string }> {
  try {
    const result = await fn()
    const detail = typeof result === "string" ? result.slice(0, 200).trim()
      : Buffer.isBuffer(result) ? `buffer=${result.length}b` : undefined
    return { status: "SUPPORTED", detail }
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err)
    if (/permission|SecurityException/i.test(msg)) return { status: "BLOCKED", detail: msg.slice(0, 200) }
    if (/not found|unknown command|No such file/i.test(msg)) return { status: "UNAVAILABLE", detail: msg.slice(0, 200) }
    return { status: "PARTIAL", detail: msg.slice(0, 200) }
  }
}

export async function probeAndroidDevice(serial: string, adbPath?: string): Promise<AndroidDeviceCapabilities> {
  const devices = await AdbClient.devices(adbPath)
  const entry = devices.find(d => d.serial === serial)
  if (!entry) {
    return {
      identity: { serial, state: "missing" },
      capabilities: { connection: { status: "UNAVAILABLE", detail: "serial not listed by adb devices" } },
      probedAt: new Date().toISOString(),
    }
  }
  if (entry.state !== "device") {
    return {
      identity: { serial, state: entry.state },
      capabilities: {
        connection: {
          status: entry.state === "unauthorized" ? "BLOCKED" : "UNAVAILABLE",
          detail: `adb state=${entry.state}`,
        },
      },
      probedAt: new Date().toISOString(),
    }
  }

  const client = new AdbClient(serial, adbPath)
  const get = async (prop: string) => (await client.shell(["getprop", prop])).trim()

  const identity: AndroidDeviceIdentity = {
    serial,
    state: entry.state,
    manufacturer: await get("ro.product.manufacturer").catch(() => undefined),
    model: await get("ro.product.model").catch(() => undefined),
    brand: await get("ro.product.brand").catch(() => undefined),
    androidVersion: await get("ro.build.version.release").catch(() => undefined),
    sdkInt: Number(await get("ro.build.version.sdk").catch(() => "NaN")) || undefined,
  }

  const sizeOut = await client.shell(["wm", "size"]).catch(() => "")
  const size = sizeOut.match(/(\d+)x(\d+)/)
  if (size) {
    identity.displayWidth = Number(size[1])
    identity.displayHeight = Number(size[2])
    identity.orientation = Number(size[1]) > Number(size[2]) ? "landscape" : "portrait"
  }
  const dens = (await client.shell(["wm", "density"]).catch(() => "")).match(/(\d+)/)
  if (dens) identity.densityDpi = Number(dens[1])

  const capabilities: AndroidDeviceCapabilities["capabilities"] = {
    connection: { status: "SUPPORTED", detail: "adb state=device" },
    shell: await probe(client, "shell", async () => client.shell(["echo", "ok"])),
    wm_size: await probe(client, "wm_size", async () => client.shell(["wm", "size"])),
    wm_density: await probe(client, "wm_density", async () => client.shell(["wm", "density"])),
    uiautomator_dump: await probe(client, "uiautomator_dump", async () => {
      const buf = await client.execOut(["uiautomator", "dump", "/dev/tty"], 30_000)
      const text = buf.toString("utf8")
      if (!text.includes("<?xml")) throw new Error("no xml hierarchy")
      return `xml=${text.length}`
    }),
    screencap: await probe(client, "screencap", async () => {
      const buf = await client.execOut(["screencap", "-p"], 30_000)
      if (buf.length < 100) throw new Error("empty screencap")
      return buf
    }),
    input_tap: await probe(client, "input_tap", async () => client.shell(["which", "input"])),
    logcat: await probe(client, "logcat", async () => client.shell(["logcat", "-d", "-t", "1"], 10_000)),
    pm_list_user0: await probe(client, "pm_list", async () => client.shell(["pm", "list", "packages", "--user", "0"], 20_000)),
    pm_list_default: await probe(client, "pm_list_default", async () => client.shell(["pm", "list", "packages"], 20_000)),
    am_start: await probe(client, "am_start", async () => {
      // `am help` exits non-zero on some OEM builds; resolve-activity is a safer probe.
      const out = await client.shell(["cmd", "package", "resolve-activity", "--brief", "--user", "0", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.android.settings"], 20_000)
      if (!out.trim()) throw new Error("empty resolve-activity")
      return out.trim().slice(0, 120)
    }),
    force_stop: await probe(client, "force_stop", async () => {
      // Dry capability: command exists; do not stop arbitrary packages.
      const out = await client.shell(["cmd", "activity", "help"], 10_000).catch(async () => client.shell(["which", "am"]))
      return String(out).slice(0, 80)
    }),
  }

  return { identity, capabilities, probedAt: new Date().toISOString() }
}
