/**
 * Secret redaction.
 *
 * The single rule: credential material must never appear in reports, logs,
 * checkpoints, regression files, memory or error messages. The Redactor is
 * registered with every secret the credential provider resolves and is applied
 * before any evidence is stored.
 */

export const REDACTED = '[REDACTED]';

const SENSITIVE_HEADER = /(authorization|proxy-authorization|cookie|set-cookie|token|secret|password|passwd|credential|api[-_]?key|session[-_]?id|private[-_]?key)/i;

const SENSITIVE_BODY_KEY = /^(password|passwd|secret|token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|client[_-]?secret|authorization|credentials?|private[_-]?key|session[_-]?id|api[_-]?secret)$/i;

const BEARER_PATTERN = /(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;

const MAX_SUMMARY_STRING = 200;
const MAX_SUMMARY_ARRAY = 5;
const MAX_SUMMARY_DEPTH = 6;

export class Redactor {
  private readonly secrets = new Set<string>();

  /** Register concrete secret values obtained from the credential provider. */
  registerSecrets(...values: Array<string | undefined | null>): void {
    for (const v of values) {
      if (typeof v === 'string' && v.length >= 4) {
        this.secrets.add(v);
      }
    }
  }

  hasSecrets(): boolean {
    return this.secrets.size > 0;
  }

  redactHeaders(headers: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers)) {
      out[key] = SENSITIVE_HEADER.test(key) ? REDACTED : this.redactText(value);
    }
    return out;
  }

  /** Deep redaction of JSON-like evidence bodies. */
  redactJsonValue(value: unknown, depth = 0): unknown {
    if (depth > MAX_SUMMARY_DEPTH) return '…';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return this.redactText(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map((v) => this.redactJsonValue(v, depth + 1));
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        out[key] = SENSITIVE_BODY_KEY.test(key) ? REDACTED : this.redactJsonValue(v, depth + 1);
      }
      return out;
    }
    return String(value);
  }

  /** Redact text: registered secrets first, then common token shapes. */
  redactText(text: string): string {
    let out = text;
    for (const secret of this.secrets) {
      if (out.includes(secret)) {
        out = out.split(secret).join(REDACTED);
      }
    }
    out = out.replace(BEARER_PATTERN, (_m, scheme: string) => `${scheme} ${REDACTED}`);
    return out;
  }

  /** Redact a shell command (e.g. generated curl) — must never leak secrets. */
  redactCommand(command: string): string {
    return this.redactText(command);
  }

  /**
   * Bounded evidence summary: truncates long strings/arrays so observations
   * stay small while remaining useful, and redacts along the way.
   */
  summarizeForEvidence(value: unknown, depth = 0): unknown {
    if (depth > MAX_SUMMARY_DEPTH) return '…';
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      const redacted = this.redactText(value);
      return redacted.length > MAX_SUMMARY_STRING
        ? `${redacted.slice(0, MAX_SUMMARY_STRING)}… (${redacted.length} chars)`
        : redacted;
    }
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) {
      if (value.length <= MAX_SUMMARY_ARRAY) {
        return value.map((v) => this.summarizeForEvidence(v, depth + 1));
      }
      return [
        ...value.slice(0, MAX_SUMMARY_ARRAY).map((v) => this.summarizeForEvidence(v, depth + 1)),
        `… (+${value.length - MAX_SUMMARY_ARRAY} more items)`
      ];
    }
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        out[key] = SENSITIVE_BODY_KEY.test(key) ? REDACTED : this.summarizeForEvidence(v, depth + 1);
      }
      return out;
    }
    return String(value);
  }
}

export function createRedactor(): Redactor {
  return new Redactor();
}
