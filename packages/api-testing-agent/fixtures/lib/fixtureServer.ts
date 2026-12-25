/**
 * Shared fixture server helpers used by all local API fixtures.
 */

import http from 'node:http';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';

export interface FixtureHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export type FixtureHandler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string | undefined,
  url: URL
) => void | Promise<void>;

export async function startFixtureServer(handler: FixtureHandler): Promise<FixtureHandle> {
  const server: Server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://fixture.local');
      void Promise.resolve(handler(req, res, body.length > 0 ? body : undefined, url)).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: 'internal_error' }));
        } else {
          res.end();
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

export function sendJson(res: http.ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
  res.statusCode = status;
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(payload));
}

export function notFound(res: http.ServerResponse): void {
  sendJson(res, 404, { error: 'not_found' });
}

export function badRequest(res: http.ServerResponse, fields: string[]): void {
  sendJson(res, 400, { error: 'validation_failed', fields });
}

export function unauthorized(res: http.ServerResponse): void {
  sendJson(res, 401, { error: 'unauthorized' });
}

export function forbidden(res: http.ServerResponse): void {
  sendJson(res, 403, { error: 'forbidden' });
}

export function parseJson(body: string | undefined): Record<string, unknown> | undefined {
  if (body === undefined) return undefined;
  try {
    const parsed = JSON.parse(body) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function newId(): string {
  return randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export interface FieldRule {
  field: string;
  required?: boolean;
  type?: 'string' | 'number' | 'integer' | 'boolean';
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  format?: 'email';
  enumValues?: Array<string | number>;
}

/** Shared request validation; the defective fixture DISABLES specific rules to seed defects. */
export function validateFields(
  payload: Record<string, unknown> | undefined,
  rules: FieldRule[],
  skip: (rule: FieldRule, check: 'required' | 'type' | 'format' | 'bounds' | 'enum' | 'length') => boolean = () => false
): string[] {
  const violations: string[] = [];
  for (const rule of rules) {
    const value = payload?.[rule.field];
    if (value === undefined || value === null) {
      if (rule.required === true && !skip(rule, 'required')) violations.push(rule.field);
      continue;
    }
    if (rule.type !== undefined && !skip(rule, 'type')) {
      const actualType = Array.isArray(value) ? 'array' : typeof value;
      const ok =
        rule.type === 'integer'
          ? actualType === 'number' && Number.isInteger(value)
          : actualType === rule.type;
      if (!ok) {
        violations.push(rule.field);
        continue;
      }
    }
    if (typeof value === 'string') {
      if (rule.minLength !== undefined && value.length < rule.minLength && !skip(rule, 'length')) violations.push(rule.field);
      if (rule.maxLength !== undefined && value.length > rule.maxLength && !skip(rule, 'length')) violations.push(rule.field);
      if (rule.format === 'email' && !EMAIL_RE.test(value) && !skip(rule, 'format')) violations.push(rule.field);
    }
    if (typeof value === 'number') {
      if (rule.minimum !== undefined && value < rule.minimum && !skip(rule, 'bounds')) violations.push(rule.field);
    }
    if (rule.enumValues !== undefined && !rule.enumValues.includes(value as string | number) && !skip(rule, 'enum')) {
      violations.push(rule.field);
    }
  }
  return violations;
}

/** Run the fixture standalone: node server.js --port 5010 (0 = dynamic). */
export async function runMain(start: (port: number) => Promise<FixtureHandle>): Promise<void> {
  const portArg = process.argv.find((arg) => arg.startsWith('--port='));
  const port = portArg !== undefined ? Number(portArg.split('=')[1]) : 0;
  const handle = await start(port);
  process.stdout.write(`${handle.url}\n`);
  process.on('SIGTERM', () => {
    void handle.close().then(() => process.exit(0));
  });
  process.on('SIGINT', () => {
    void handle.close().then(() => process.exit(0));
  });
}
