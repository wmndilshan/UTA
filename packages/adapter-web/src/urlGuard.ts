import { lookup } from "node:dns/promises"
import { isIP } from "node:net"

const allowPrivateEnv = () =>
  process.env.UTA_ALLOW_PRIVATE_URLS === "true" || process.env.ALLOW_PRIVATE_URLS === "true"

export function isPrivateIPv4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number)
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && (b ?? 0) >= 64 && (b ?? 0) <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && (b ?? 0) >= 16 && (b ?? 0) <= 31) ||
    (a === 192 && b === 168)
  )
}

export function isPrivateIPv6(ip: string): boolean {
  const value = ip.toLowerCase()
  if (value === "::1" || value === "::") return true
  if (value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe80")) return true
  const dotted = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (dotted?.[1]) return isPrivateIPv4(dotted[1])
  const hex = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hex?.[1] && hex[2]) {
    const high = parseInt(hex[1], 16)
    const low = parseInt(hex[2], 16)
    return isPrivateIPv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
  }
  return false
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return isPrivateIPv4(address)
  if (family === 6) return isPrivateIPv6(address)
  return false
}

export function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return true
  return isPrivateAddress(host)
}

function parseHttpUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`)
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Blocked URL scheme "${parsed.protocol}" (only http/https allowed)`)
  }
  return parsed
}

function checkHostname(hostname: string): void {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (isLocalOrPrivateHost(host)) {
    throw new Error(`Blocked private host: ${host}`)
  }
}

/** Synchronous check: scheme + literal host/IP. */
export function assertSafeUrl(rawUrl: string, allowPrivate = allowPrivateEnv()): string {
  const parsed = parseHttpUrl(rawUrl)
  if (!allowPrivate) checkHostname(parsed.hostname)
  return parsed.toString()
}

/**
 * Async check with DNS resolution (SSRF / DNS-rebinding).
 * `trustedHosts` (base URL + allowedHosts) may use private addresses for local fixtures.
 */
export async function assertSafeUrlResolved(
  rawUrl: string,
  options: { allowPrivate?: boolean; trustedHosts?: string[] } = {},
): Promise<string> {
  const allowPrivate = options.allowPrivate ?? allowPrivateEnv()
  const parsed = parseHttpUrl(rawUrl)
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  const trusted = new Set((options.trustedHosts ?? []).map(h => h.toLowerCase()))

  if (allowPrivate || trusted.has(host)) return parsed.toString()

  checkHostname(parsed.hostname)

  if (!isIP(host)) {
    const records = await lookup(parsed.hostname, { all: true })
    for (const record of records) {
      if (isPrivateAddress(record.address)) {
        throw new Error(`Blocked: ${parsed.hostname} resolves to private address ${record.address}`)
      }
    }
  }
  return parsed.toString()
}

/** Hostnames that belong to the app under test (base + allowedHosts). */
export function trustedHostsForTarget(baseUrl: string, allowedHosts: string[] = []): string[] {
  const hosts = new Set<string>()
  try {
    hosts.add(new URL(baseUrl).hostname.toLowerCase())
  } catch {
    // ignore
  }
  for (const pattern of allowedHosts) {
    const rule = pattern.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^\*\./, "")
    if (rule) hosts.add(rule)
  }
  return [...hosts]
}
