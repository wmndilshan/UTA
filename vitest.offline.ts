/**
 * Loaded by every deterministic suite. A fetch to any host other than loopback fails at
 * once, so a test that reaches an external or paid API can never run (or spend) by
 * accident: it fails with a message saying which suite it belongs to.
 */
const realFetch = globalThis.fetch

function hostnameOf(input: RequestInfo | URL): string | undefined {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined // a relative URL has no host to leave the process from
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : undefined
}

const isLoopback = (hostname: string) =>
  hostname === "localhost" ||
  hostname === "0.0.0.0" ||
  hostname === "::1" ||
  hostname === "[::1]" ||
  /^127(\.\d{1,3}){3}$/.test(hostname)

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const hostname = hostnameOf(input)
  if (hostname && !isLoopback(hostname)) {
    throw new Error(
      `[offline suite] fetch to ${hostname} is blocked: the default test suites never call an external or paid API. ` +
        "A test that needs one belongs in *.live.test.ts and runs only through pnpm test:live.",
    )
  }
  return realFetch(input, init)
}) as typeof fetch
