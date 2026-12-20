// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { runAgent, type AgentRequestBody } from '../sse';

// G1 finding: a headless run that parked on an approval waited for the harness timeout (30 minutes) before it was
// recorded as a crash. A harness client cannot answer an approval, so it cancels the run and fails at once, saying why.

let server: http.Server | null = null;
const cancels: string[] = [];
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
  cancels.length = 0;
});

const BODY: AgentRequestBody = { sessionId: 's', projectRoot: '/tmp/x', projectName: 'x', messages: [{ role: 'user', content: 'hi' }], model: 'm', providerId: 'openai', apiKey: 'k' };
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;

async function start(handler: (res: http.ServerResponse) => void): Promise<string> {
  server = http.createServer((req, res) => {
    if (req.url?.includes('/cancel')) {
      cancels.push(req.url);
      res.writeHead(200).end('{}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    handler(res);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe('a headless client meeting an approval', () => {
  it('cancels the run and fails with the reason instead of waiting', async () => {
    const baseUrl = await start((res) => {
      res.write(frame({ type: 'text_delta', delta: 'working' }));
      res.write(frame({ type: 'structured_event', event: { type: 'tool.approval.required', runId: 'run:1:abc', payload: { toolCallId: 'call-1', tool: 'run_command', reason: 'needs approval: rm -rf build' } } }));
      // The server now waits for an answer and sends nothing more.
    });
    const started = Date.now();
    await expect(runAgent(BODY, { baseUrl, timeoutMs: 20_000, failOnApproval: true })).rejects.toThrow(/approval.*run_command.*needs approval: rm -rf build/s);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(cancels).toEqual(['/api/code-space/runs/run%3A1%3Aabc/cancel']);
  });

  it('ignores a trust question, which never holds the run', async () => {
    for (const tool of ['trust_workspace', 'trust_hooks']) {
      const baseUrl = await start((res) => {
        res.write(frame({ type: 'structured_event', event: { type: 'tool.approval.required', runId: 'run:1:abc', payload: { tool, reason: 'This folder has instruction files.' } } }));
        res.write(frame({ type: 'text_delta', delta: 'done' }));
        res.end();
      });
      const result = await runAgent(BODY, { baseUrl, timeoutMs: 20_000, failOnApproval: true });
      expect(result.text, tool).toBe('done');
      expect(cancels, tool).toEqual([]);
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('keeps reading when the option is off, as before', async () => {
    const baseUrl = await start((res) => {
      res.write(frame({ type: 'structured_event', event: { type: 'tool.approval.required', runId: 'run:1:abc', payload: { tool: 'run_command', reason: 'x' } } }));
      res.write(frame({ type: 'text_delta', delta: 'done' }));
      res.end();
    });
    const result = await runAgent(BODY, { baseUrl, timeoutMs: 20_000 });
    expect(result.text).toBe('done');
    expect(cancels).toEqual([]);
  });
});
