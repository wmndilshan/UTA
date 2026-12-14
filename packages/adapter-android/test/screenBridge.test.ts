import { describe, expect, it, vi } from "vitest"
import { ScreenBridgeClient, isWirelessSerial } from "../src/screenBridge"

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

describe("isWirelessSerial", () => {
  it("detects host:port serials", () => {
    expect(isWirelessSerial("192.168.1.20:5555")).toBe(true)
    expect(isWirelessSerial("VXXNU20908100894")).toBe(false)
    expect(isWirelessSerial(undefined)).toBe(false)
  })
})

describe("ScreenBridgeClient", () => {
  it("detects adb-remote flavor and selects a device", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith("/api/adb/status")) return new Response("missing", { status: 404 })
      if (url.endsWith("/api/status") && (!init || init.method === undefined || init.method === "GET")) {
        return jsonResponse({
          ok: true,
          adb: true,
          devices: [{ serial: "ABC123", state: "device" }],
          selected: null,
          size: { width: 1080, height: 2400 },
        })
      }
      if (url.endsWith("/api/select")) {
        expect(JSON.parse(String(init?.body))).toEqual({ serial: "ABC123" })
        return jsonResponse({ ok: true })
      }
      if (url.endsWith("/api/input")) {
        expect(JSON.parse(String(init?.body))).toMatchObject({ action: "tap", normalized: true })
        return jsonResponse({ ok: true, latencyMs: 12 })
      }
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch

    const client = new ScreenBridgeClient({ baseUrl: "http://127.0.0.1:3210", fetchImpl })
    const status = await client.status()
    expect(status.flavor).toBe("adb-remote")
    expect(status.devices[0]?.serial).toBe("ABC123")
    expect(status.resolution).toEqual({ width: 1080, height: 2400 })

    await expect(client.select("ABC123")).resolves.toEqual({ ok: true })
    await expect(client.tapNormalized(0.5, 0.5)).resolves.toEqual({ ok: true, latencyMs: 12 })
    await expect(client.resolvePreviewUrl()).resolves.toBe("http://127.0.0.1:3210/")
  })

  it("detects signaling flavor and uses /api/adb paths", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.endsWith("/api/adb/status")) {
        return jsonResponse({
          ok: true,
          devices: [{ serial: "USB1", state: "device" }],
          selected: "USB1",
          resolution: { width: 720, height: 1600 },
        })
      }
      if (url.endsWith("/api/adb/wireless")) {
        return jsonResponse({ ok: true, serial: "10.0.0.8:5555" })
      }
      throw new Error(`unexpected ${url}`)
    }

    const client = new ScreenBridgeClient({
      baseUrl: "http://127.0.0.1:3000",
      token: "secret",
      fetchImpl,
    })
    const status = await client.status()
    expect(status.flavor).toBe("signaling")
    expect(status.selected).toBe("USB1")
    await expect(client.resolvePreviewUrl()).resolves.toBe("http://127.0.0.1:3000/control.html")

    const wifi = await client.connectWireless({ host: "10.0.0.8", port: 5555, tcpip: true, serial: "USB1" })
    expect(wifi).toEqual({ ok: true, serial: "10.0.0.8:5555" })
    const wirelessCall = calls.find(call => call.url.endsWith("/api/adb/wireless"))
    expect(wirelessCall?.init?.headers).toMatchObject({ "x-adb-token": "secret" })
  })

  it("rejects bare WebRTC /api/status without ADB routes", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/api/adb/status")) return new Response("missing", { status: 404 })
      if (url.endsWith("/api/status")) return jsonResponse({ ok: true, service: "android-webrtc-mirror" })
      throw new Error(`unexpected ${url}`)
    }) as unknown as typeof fetch

    const client = new ScreenBridgeClient({ baseUrl: "http://127.0.0.1:3000", fetchImpl })
    await expect(client.status()).rejects.toThrow(/adb-control|\/api\/adb\/status/)
  })
})
