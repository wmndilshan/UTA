import { afterEach, describe, expect, it, vi } from "vitest"
import { AdbClient, connectWifi, parseWifiAddress } from "../src/index"

afterEach(() => vi.restoreAllMocks())

/** A phone on the cable plus whatever answers on Wi-Fi, without running adb. */
function fakeAdb(options: { usb?: string[]; connected?: string[]; wifiHardware?: string; address?: string } = {}) {
  const usb = options.usb ?? ["USB1"]
  const calls: string[] = []
  vi.spyOn(AdbClient, "devices").mockResolvedValue([...usb, ...(options.connected ?? [])].map(serial => ({ serial, state: "device" })))
  vi.spyOn(AdbClient, "connectTcp").mockImplementation(async target => void calls.push(`connect ${target}`))
  vi.spyOn(AdbClient, "disconnectTcp").mockImplementation(async target => void calls.push(`disconnect ${target}`))
  vi.spyOn(AdbClient.prototype, "raw").mockImplementation(async function (this: AdbClient, args) {
    if (args[0] === "tcpip") calls.push(args.join(" "))
    return { stdout: Buffer.from(""), stderr: "" }
  })
  vi.spyOn(AdbClient.prototype, "shell").mockImplementation(async function (this: AdbClient, args) {
    if (args[0] === "ip") return options.address ?? "    inet 192.168.1.5/24 brd 192.168.1.255 scope global wlan0"
    return this.serial.includes(":") ? options.wifiHardware ?? "HW1" : "HW1"
  })
  return calls
}

describe("USB to Wi-Fi adb", () => {
  it("parses addresses and refuses anything else", () => {
    expect(parseWifiAddress("auto")).toEqual({ port: 5555 })
    expect(parseWifiAddress("10.0.0.8")).toEqual({ host: "10.0.0.8", port: 5555 })
    expect(parseWifiAddress("10.0.0.8:4444")).toEqual({ host: "10.0.0.8", port: 4444 })
    expect(() => parseWifiAddress("10.0.0.8; rm -rf /")).toThrow("invalid Wi-Fi address")
  })

  it("reads the phone's own address over USB and switches", async () => {
    const calls = fakeAdb()
    await expect(connectWifi()).resolves.toBe("192.168.1.5:5555")
    expect(calls).toEqual(["tcpip 5555", "connect 192.168.1.5:5555"])
  })

  it("reuses a connection that is already up", async () => {
    const calls = fakeAdb({ connected: ["192.168.1.5:5555"] })
    await expect(connectWifi({ serial: "USB1" })).resolves.toBe("192.168.1.5:5555")
    expect(calls).toEqual([])
  })

  it("refuses a different phone answering at that address", async () => {
    const calls = fakeAdb({ wifiHardware: "OTHER" })
    await expect(connectWifi({ serial: "USB1" })).rejects.toThrow("different phone")
    expect(calls.at(-1)).toBe("disconnect 192.168.1.5:5555")
  })

  it("explains a phone without Wi-Fi, and never guesses between two phones", async () => {
    fakeAdb({ address: "" })
    await expect(connectWifi({ serial: "USB1" })).rejects.toThrow("no Wi-Fi address")
    vi.restoreAllMocks()
    fakeAdb({ usb: ["USB1", "USB2"] })
    await expect(connectWifi()).rejects.toThrow("found 2")
  })
})
