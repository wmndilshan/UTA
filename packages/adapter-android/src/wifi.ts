import { AdbClient, AdbError } from "./AdbClient"

export interface WifiOptions {
  /** USB serial to switch. Optional when the phone already listens on Wi-Fi and `host` is known. */
  serial?: string
  /** `auto` reads the address from the phone over USB; otherwise `host` or `host:port`. */
  address?: string
  adbPath?: string
}

export function parseWifiAddress(address = "auto"): { host?: string; port: number } {
  const text = address.trim()
  if (!text || text === "auto") return { port: 5555 }
  const match = text.match(/^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/)
  const port = Number(match?.[2] ?? 5555)
  if (!match || port < 1 || port > 65_535) throw new AdbError(`invalid Wi-Fi address "${address}" (use auto, host or host:port)`)
  return { host: match[1]!, port }
}

const hardwareSerial = async (client: AdbClient) => (await client.shell(["getprop", "ro.serialno"])).trim()

/**
 * USB → Wi-Fi adb, without any helper server. Returns the `host:port` serial to use from now on.
 * The phone that answers must be the one on the cable: addresses move between devices.
 */
export async function connectWifi(options: WifiOptions = {}): Promise<string> {
  const { host: wanted, port } = parseWifiAddress(options.address)
  const devices = (await AdbClient.devices(options.adbPath)).filter(device => device.state === "device")
  const usb = options.serial?.includes(":") ? undefined : options.serial ?? (wanted ? undefined : (await onlyUsb(devices)).serial)
  if (!usb) {
    const target = wanted ? `${wanted}:${port}` : options.serial!
    await AdbClient.connectTcp(target, options.adbPath)
    return target
  }

  const cable = await AdbClient.connect(usb, options.adbPath)
  const host = wanted ?? (await cable.shell(["ip", "-f", "inet", "addr", "show", "wlan0"])).match(/inet (\d+(?:\.\d+){3})/)?.[1]
  if (!host) throw new AdbError(`${usb} has no Wi-Fi address; connect it to the same network as this computer`)
  const target = `${host}:${port}`
  if (!devices.some(device => device.serial === target)) {
    await cable.raw(["tcpip", String(port)])
    await AdbClient.connectTcp(target, options.adbPath)
  }
  // adbd restarted, so the cable connection has to be read again.
  await cable.raw(["wait-for-device"], 15_000)
  const [overCable, overWifi] = await Promise.all([hardwareSerial(cable), hardwareSerial(new AdbClient(target, options.adbPath))])
  if (overCable !== overWifi) {
    await AdbClient.disconnectTcp(target, options.adbPath)
    throw new AdbError(`${target} is a different phone than ${usb}`)
  }
  return target
}

/** Closes the network port again: adb over Wi-Fi stays open to the whole network until then. */
export async function disableWifi(serial: string, adbPath?: string): Promise<void> {
  await (await AdbClient.connect(serial, adbPath)).raw(["usb"])
  if (serial.includes(":")) await AdbClient.disconnectTcp(serial, adbPath)
}

async function onlyUsb(devices: { serial: string }[]): Promise<{ serial: string }> {
  const cabled = devices.filter(device => !device.serial.includes(":"))
  if (cabled.length !== 1) throw new AdbError(`expected exactly one USB phone, found ${cabled.length}; pass --serial`)
  return cabled[0]!
}
