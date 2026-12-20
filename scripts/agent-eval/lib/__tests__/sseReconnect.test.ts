// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { runAgent, type AgentRequestBody } from '../sse';

// Live probe P38 (two attempts in one runner process): the first attempt ran for 54 minutes, and the next one failed with "fetch failed" before
// sending anything, because the pooled connection had been closed by the server while it sat idle. A request that fails to connect is sent once more.

let server: http.Server | null = null;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

const BODY: AgentRequestBody = { sessionId: 's', projectRoot: '/tmp/x', projectName: 'x', messages: [{ role: 'user', content: 'hi' }], model: 'm', providerId: 'openai', apiKey: 'k' };
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

async function start(onRequest: (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void): Promise<{ baseUrl: string; seen: () => number }> {
  let n = 0;
  server = http.createServer((req, res) => {
    n += 1;
    onRequest(req, res, n);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return { baseUrl: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, seen: () => n };
}

describe('a request whose connection dies before any answer', () => {
  it('is sent once more and the run goes on', async () => {
    const { baseUrl, seen } = await start((req, res, n) => {
      if (n === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(frame({ type: 'text_delta', delta: 'done' }));
      res.end();
    });
    const result = await runAgent(BODY, { baseUrl, timeoutMs: 20_000 });
    expect(result.text).toBe('done');
    expect(seen()).toBe(2);
  });

  it('is not sent a third time', async () => {
    const { baseUrl, seen } = await start((req) => req.socket.destroy());
    await expect(runAgent(BODY, { baseUrl, timeoutMs: 20_000 })).rejects.toThrow();
    expect(seen()).toBe(2);
  });

  it('does not resend a request the server answered with an error status', async () => {
    const { baseUrl, seen } = await start((_req, res) => {
      res.writeHead(500).end('boom');
    });
    await expect(runAgent(BODY, { baseUrl, timeoutMs: 20_000 })).rejects.toThrow(/500/);
    expect(seen()).toBe(1);
  });
});
