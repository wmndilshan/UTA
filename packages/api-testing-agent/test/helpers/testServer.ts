import http from 'node:http';
import type { Server } from 'node:http';

export interface TestServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
  requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body?: string }>;
}

export type Handler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string | undefined,
  state: { requests: TestServerHandle['requests'] }
) => void | Promise<void>;

export async function startTestServer(handler: Handler): Promise<TestServerHandle> {
  const requests: TestServerHandle['requests'] = [];
  const state = { requests };
  const server = http.createServer((req, res) => {
    let body: string | undefined;
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body = (body ?? '') + chunk;
    });
    req.on('end', () => {
      requests.push({ method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body });
      void Promise.resolve(handler(req, res, body, state)).catch(() => {
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}

export function readJson(res: http.ServerResponse, statusCode: number, payload: unknown, headers: Record<string, string> = {}): void {
  res.statusCode = statusCode;
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(payload));
}
