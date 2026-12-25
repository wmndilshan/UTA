/**
 * Network guard: target allowlisting, SSRF and cloud-metadata protection.
 *
 * Rules:
 *  1. Requests must target an allowed origin (the configured target plus any
 *     explicitly allowed origins).
 *  2. Non-allowlisted loopback/private targets are allowed only through the
 *     explicit allowLoopback / allowPrivateNetwork flags.
 *  3. The cloud metadata address (169.254.169.254) is always blocked.
 *  4. Hostnames that were explicitly allowlisted are DNS-resolved and every
 *     resolved address is checked (best-effort DNS-rebinding defense);
 *     metadata addresses are blocked even for allowlisted names.
 */

import { lookup } from 'node:dns/promises';
import type { NetworkPolicy } from '../domain/config.js';
import { NetworkPolicyViolation } from '../domain/errors.js';

export interface IpClassification {
  loopback: boolean;
  private: boolean;
  linkLocal: boolean;
  metadata: boolean;
}

const METADATA_IP = '169.254.169.254';

function parseIpv4(host: string): number[] | undefined {
  const parts = host.split('.');
  if (parts.length !== 4) return undefined;
  const bytes = parts.map((p) => Number(p));
  if (bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) return undefined;
  return bytes;
}

export function classifyIp(host: string): IpClassification {
  const bare = host.replace(/^\[|\]$/g, '');
  const none: IpClassification = { loopback: false, private: false, linkLocal: false, metadata: false };

  // IPv6 (possibly IPv4-mapped).
  if (bare.includes(':')) {
    const lowered = bare.toLowerCase();
    if (lowered === '::1' || lowered === '::') return { ...none, loopback: true };
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(lowered);
    if (mapped) return classifyIp(mapped[1] as string);
    if (/^f[cd][0-9a-f]{2}:/i.test(lowered)) return { ...none, private: true };
    if (/^fe[89ab][0-9a-f]:/i.test(lowered)) return { ...none, linkLocal: true };
    return none;
  }

  const bytes = parseIpv4(bare);
  if (!bytes) return none;
  const [a, b] = [bytes[0] as number, bytes[1] as number];
  const loopback = a === 127;
  const privateRange = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 0;
  const linkLocal = a === 169 && b === 254;
  const metadata = bare === METADATA_IP;
  return { loopback, private: privateRange, linkLocal, metadata };
}

function isLiteralIp(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '');
  return parseIpv4(bare) !== undefined || bare.includes(':');
}

export interface NetworkGuard {
  checkUrl(url: string, opts?: { forRedirect?: boolean }): Promise<void>;
  classify(hostname: string): IpClassification;
  readonly loopbackAutoAllowed: boolean;
}

export function buildNetworkGuard(policy: NetworkPolicy | undefined, targetBaseUrl: string): NetworkGuard {
  const allowedOrigins = new Set<string>();
  for (const origin of policy?.allowedOrigins ?? []) {
    allowedOrigins.add(origin.toLowerCase());
  }
  try {
    const target = new URL(targetBaseUrl);
    // Allow exactly the target origin: host:port when a port is given,
    // hostname only when the scheme default port is implied.
    if (target.port !== '') {
      allowedOrigins.add(`${target.hostname.toLowerCase()}:${target.port}`);
    } else {
      allowedOrigins.add(target.hostname.toLowerCase());
    }
  } catch {
    // Invalid base URL is rejected by config validation earlier.
  }

  const targetHost = (() => {
    try {
      return new URL(targetBaseUrl).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const targetIsLoopback = isLiteralIp(targetHost) ? classifyIp(targetHost).loopback : targetHost === 'localhost';

  const allowLoopback = policy?.allowLoopback ?? targetIsLoopback;
  const allowPrivateNetwork = policy?.allowPrivateNetwork ?? false;

  async function checkResolvedAddresses(hostname: string, explicitlyAllowlisted: boolean): Promise<void> {
    let addresses: Array<{ address: string }>;
    try {
      addresses = await lookup(hostname, { all: true });
    } catch (err) {
      throw new NetworkPolicyViolation(`DNS resolution failed for allowlisted host '${hostname}': ${(err as Error).message}`, {
        hostname
      });
    }
    for (const { address } of addresses) {
      const classification = classifyIp(address);
      if (classification.metadata) {
        throw new NetworkPolicyViolation(
          `Allowlisted host '${hostname}' resolves to the cloud metadata address ${address}; blocked.`,
          { hostname, address }
        );
      }
      if (!explicitlyAllowlisted) {
        if ((classification.loopback && !allowLoopback) || ((classification.private || classification.linkLocal) && !allowPrivateNetwork)) {
          throw new NetworkPolicyViolation(
            `Host '${hostname}' resolves to a restricted address (${address}) not permitted by the network policy.`,
            { hostname, address }
          );
        }
      }
    }
  }

  return {
    loopbackAutoAllowed: allowLoopback,
    classify: (hostname) => classifyIp(hostname),
    async checkUrl(url, opts) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new NetworkPolicyViolation(`Invalid URL: ${url}`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new NetworkPolicyViolation(`Only http/https URLs are permitted, got '${parsed.protocol}'`, { url });
      }
      if (parsed.username || parsed.password) {
        throw new NetworkPolicyViolation('URLs with embedded credentials are rejected', { url });
      }

      const hostname = parsed.hostname.toLowerCase();
      const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      const hostKey = `${hostname}:${port}`;
      const hostKeyDefaultPort = hostname;

      const explicitlyAllowlisted =
        allowedOrigins.has(hostname) ||
        allowedOrigins.has(hostKey) ||
        (port === '80' || port === '443') && allowedOrigins.has(hostKeyDefaultPort);

      if (explicitlyAllowlisted) {
        // Rebinding defense: verify resolved addresses (metadata always blocked).
        if (!isLiteralIp(hostname) && hostname !== 'localhost') {
          await checkResolvedAddresses(hostname, true);
        }
        return;
      }

      if (hostname === 'localhost') {
        if (allowLoopback) return;
        throw new NetworkPolicyViolation('Localhost access requires allowLoopback in the network policy', { url });
      }

      if (isLiteralIp(hostname)) {
        const classification = classifyIp(hostname);
        if (classification.metadata) {
          throw new NetworkPolicyViolation('Cloud metadata address is always blocked', { url });
        }
        if (classification.loopback && allowLoopback) return;
        if ((classification.private || classification.linkLocal) && allowPrivateNetwork && !classification.metadata) {
          return;
        }
        throw new NetworkPolicyViolation(`Target origin '${hostname}:${port}' is not allowlisted`, { url, forRedirect: opts?.forRedirect === true });
      }

      // Hostnames that were not explicitly allowlisted are always blocked:
      // the agent never performs uncontrolled endpoint discovery.
      throw new NetworkPolicyViolation(`Target origin '${hostname}:${port}' is not allowlisted`, { url, forRedirect: opts?.forRedirect === true });
    }
  };
}
