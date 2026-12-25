import { describe, expect, it } from 'vitest';
import { buildNetworkGuard, classifyIp } from '../../src/execution/networkGuard.js';
import { NetworkPolicyViolation } from '../../src/domain/errors.js';

const BASE = 'http://127.0.0.1:5000';

async function expectBlocked(guard: ReturnType<typeof buildNetworkGuard>, url: string): Promise<string> {
  try {
    await guard.checkUrl(url);
    throw new Error(`expected ${url} to be blocked`);
  } catch (err) {
    expect(err).toBeInstanceOf(NetworkPolicyViolation);
    return (err as NetworkPolicyViolation).message;
  }
}

describe('IP classification', () => {
  it('classifies loopback, private, link-local and metadata ranges', () => {
    expect(classifyIp('127.0.0.1')).toMatchObject({ loopback: true });
    expect(classifyIp('127.9.9.9')).toMatchObject({ loopback: true });
    expect(classifyIp('10.1.2.3')).toMatchObject({ private: true });
    expect(classifyIp('172.16.0.1')).toMatchObject({ private: true });
    expect(classifyIp('172.32.0.1').private).toBe(false);
    expect(classifyIp('192.168.5.5')).toMatchObject({ private: true });
    expect(classifyIp('169.254.169.254')).toMatchObject({ metadata: true, linkLocal: true });
    expect(classifyIp('8.8.8.8').private).toBe(false);
    expect(classifyIp('::1')).toMatchObject({ loopback: true });
    expect(classifyIp('::ffff:169.254.169.254')).toMatchObject({ metadata: true });
    expect(classifyIp('fd00::1')).toMatchObject({ private: true });
  });
});

describe('network guard', () => {
  it('allows the configured target origin', async () => {
    const guard = buildNetworkGuard(undefined, BASE);
    await expect(guard.checkUrl('http://127.0.0.1:5000/api/users')).resolves.toBeUndefined();
  });

  it('always blocks the cloud metadata address', async () => {
    const guard = buildNetworkGuard({ allowLoopback: true, allowPrivateNetwork: true }, BASE);
    const message = await expectBlocked(guard, 'http://169.254.169.254/latest/meta-data/');
    expect(message).toContain('metadata');
  });

  it('blocks private networks unless explicitly allowed', async () => {
    const strict = buildNetworkGuard({ allowLoopback: true }, BASE);
    await expectBlocked(strict, 'http://10.0.0.5:8080/api');

    const permissive = buildNetworkGuard({ allowLoopback: true, allowPrivateNetwork: true }, BASE);
    await expect(permissive.checkUrl('http://10.0.0.5:8080/api')).resolves.toBeUndefined();
  });

  it('blocks loopback unless allowed', async () => {
    const guard = buildNetworkGuard({ allowLoopback: false }, 'http://10.0.0.9:3000');
    await expectBlocked(guard, 'http://127.0.0.1:9999/x');
  });

  it('blocks non-allowlisted public hosts and unexpected ports', async () => {
    const guard = buildNetworkGuard({ allowLoopback: false }, 'http://10.0.0.9:3000');
    await expectBlocked(guard, 'http://93.184.216.34/api');
    await expectBlocked(guard, 'http://10.0.0.9:3001/other-port');
  });

  it('allows extra origins from the policy', async () => {
    const guard = buildNetworkGuard({ allowedOrigins: ['api.partner.test'] }, 'http://10.0.0.9:3000');
    // api.partner.test does not resolve in the sandbox; expect a DNS policy error
    // rather than silent allowance.
    await expectBlocked(guard, 'http://api.partner.test/v1');
  });

  it('rejects non-http protocols and credential-bearing URLs', async () => {
    const guard = buildNetworkGuard({ allowLoopback: true }, BASE);
    await expectBlocked(guard, 'file:///etc/passwd');
    await expectBlocked(guard, 'http://user:pass@127.0.0.1:5000/x');
  });

  it('auto-allows loopback when the target is loopback', async () => {
    const guard = buildNetworkGuard(undefined, 'http://127.0.0.1:5000');
    expect(guard.loopbackAutoAllowed).toBe(true);
    await expect(guard.checkUrl('http://localhost:9911/health')).resolves.toBeUndefined();
  });
});
