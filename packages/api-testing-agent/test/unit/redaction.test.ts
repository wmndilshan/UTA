import { describe, expect, it } from 'vitest';
import { createRedactor, REDACTED } from '../../src/domain/redaction.js';

describe('secret redaction', () => {
  it('redacts sensitive headers by name', () => {
    const redactor = createRedactor();
    const out = redactor.redactHeaders({
      'content-type': 'application/json',
      Authorization: 'Bearer abc',
      'X-API-Key': 'abc',
      Cookie: 'session=xyz',
      'X-Total-Count': '5'
    });
    expect(out['content-type']).toBe('application/json');
    expect(out['X-Total-Count']).toBe('5');
    expect(out['Authorization']).toBe(REDACTED);
    expect(out['X-API-Key']).toBe(REDACTED);
    expect(out['Cookie']).toBe(REDACTED);
  });

  it('redacts registered secrets anywhere in text', () => {
    const redactor = createRedactor();
    redactor.registerSecrets('super-secret-token-value');
    expect(redactor.redactText('token=super-secret-token-value&x=1')).toBe(
      `token=${REDACTED}&x=1`
    );
  });

  it('redacts Bearer schemes even when the token is unknown', () => {
    const redactor = createRedactor();
    expect(redactor.redactText('Authorization: Bearer eyJhbGciOi.eyJzdWI.SflKxwRJ')).toBe(
      `Authorization: Bearer ${REDACTED}`
    );
  });

  it('redacts sensitive keys deep inside JSON bodies', () => {
    const redactor = createRedactor();
    const out = redactor.redactJsonValue({
      user: { name: 'ada', password: 'hunter2', tokens: { access_token: 'xyz' } },
      note: 'harmless'
    }) as Record<string, unknown>;
    const user = out['user'] as Record<string, unknown>;
    expect(user['name']).toBe('ada');
    expect(user['password']).toBe(REDACTED);
    const tokens = user['tokens'] as Record<string, unknown>;
    expect(tokens['access_token']).toBe(REDACTED);
  });

  it('redacts secrets in shell commands', () => {
    const redactor = createRedactor();
    redactor.registerSecrets('sk-live-123456');
    const cmd = redactor.redactCommand(
      `curl -X GET http://x/api -H "Authorization: Bearer sk-live-123456"`
    );
    expect(cmd).not.toContain('sk-live-123456');
    expect(cmd).toContain(REDACTED);
  });

  it('summarizeForEvidence bounds large payloads', () => {
    const redactor = createRedactor();
    const big = Array.from({ length: 50 }, (_, i) => ({ id: i }));
    const summary = redactor.summarizeForEvidence(big) as unknown[];
    expect(summary.length).toBe(6);
    expect(String(summary[5])).toContain('+45 more items');
    const longString = 'x'.repeat(5000);
    const summarized = redactor.summarizeForEvidence(longString) as string;
    expect(summarized.length).toBeLessThan(260);
  });
});
