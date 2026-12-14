import { describe, expect, it } from "vitest"
import {
  assertSafeUrl,
  isLocalOrPrivateHost,
  isPrivateIPv4,
  isPrivateIPv6,
  trustedHostsForTarget,
} from "../src/urlGuard"

describe("urlGuard", () => {
  it("detects private IPv4 and IPv6 addresses", () => {
    expect(isPrivateIPv4("127.0.0.1")).toBe(true)
    expect(isPrivateIPv4("10.0.0.2")).toBe(true)
    expect(isPrivateIPv4("192.168.1.1")).toBe(true)
    expect(isPrivateIPv4("8.8.8.8")).toBe(false)
    expect(isPrivateIPv6("::1")).toBe(true)
    expect(isPrivateIPv6("fe80::1")).toBe(true)
  })

  it("treats localhost-style hosts as private", () => {
    expect(isLocalOrPrivateHost("localhost")).toBe(true)
    expect(isLocalOrPrivateHost("app.localhost")).toBe(true)
    expect(isLocalOrPrivateHost("example.com")).toBe(false)
  })

  it("blocks literal private hosts unless allowPrivate", () => {
    expect(() => assertSafeUrl("http://127.0.0.1:4173/", false)).toThrow(/private/)
    expect(assertSafeUrl("http://127.0.0.1:4173/", true)).toContain("127.0.0.1")
    expect(assertSafeUrl("https://example.com/path", false)).toContain("example.com")
  })

  it("collects trusted hosts from base URL and allowlist", () => {
    expect(trustedHostsForTarget("http://127.0.0.1:4173/", ["*.example.com", "auth.other.com"])).toEqual(
      expect.arrayContaining(["127.0.0.1", "example.com", "auth.other.com"]),
    )
  })
})
