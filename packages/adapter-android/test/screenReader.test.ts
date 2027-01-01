import { createServer, type AddressInfo, type Server } from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import { AdbClient } from "../src/AdbClient"
import { ScreenReader } from "../src/screenReader"

let server: Server | undefined
const kill = vi.fn()

/** A fake phone side: `answer` returns the XML for a request, or undefined to hang up. */
async function phone(answer: (request: string) => string | undefined): Promise<AdbClient> {
  server = createServer(socket => socket.on("error", () => undefined).on("data", data => {
    const xml = answer(String(data).trim())
    if (xml === undefined) return socket.destroy()
    const body = Buffer.from(xml)
    const reply = Buffer.concat([Buffer.alloc(4), body])
    reply.writeUInt32BE(body.length)
    // Split inside the length and inside the text: TCP may cut anywhere.
    socket.write(reply.subarray(0, 2))
    setTimeout(() => socket.write(reply.subarray(2, 7)), 5)
    setTimeout(() => socket.write(reply.subarray(7)), 10)
  }))
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve))
  const adb = new AdbClient("fake")
  vi.spyOn(adb, "raw").mockResolvedValue({ stdout: Buffer.from(`${(server!.address() as AddressInfo).port}\n`), stderr: "" })
  vi.spyOn(adb, "shell").mockResolvedValue("")
  vi.spyOn(adb, "startOnDevice").mockResolvedValue({ kill } as never)
  return adb
}

describe("screen reader", () => {
  afterEach(() => { server?.close(); vi.restoreAllMocks() })

  it("reads whole screens over one connection, however the bytes are split", async () => {
    let count = 0
    const reader = await ScreenReader.open(await phone(() => `<hierarchy n="${++count}">දීමනා</hierarchy>`))
    expect(await reader.read()).toBe('<hierarchy n="2">දීමනා</hierarchy>')
    expect(await reader.read()).toBe('<hierarchy n="3">දීමනා</hierarchy>')
    await reader.close()
  })

  it("stops the helper and frees its port when nothing answers on the phone", async () => {
    const adb = await phone(() => undefined)
    await expect(ScreenReader.open(adb)).rejects.toThrow(/closed/)
    expect(kill).toHaveBeenCalled()
    expect(vi.mocked(adb.raw).mock.calls.at(-1)![0]).toEqual(["forward", "--remove", expect.stringMatching(/^tcp:\d+$/)])
  })

  it("fails the read when the phone hangs up mid-session", async () => {
    let first = true
    const reader = await ScreenReader.open(await phone(() => (first ? (first = false, "<hierarchy/>") : undefined)))
    await expect(reader.read()).rejects.toThrow(/closed/)
    await expect(reader.read()).rejects.toThrow(/not connected/)
    await reader.close()
  })
})
