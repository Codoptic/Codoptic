// @vitest-environment node
// V4 point 2 in the editor: a turn whose final answer is streamed again after the text it already wrote shows it once, and
// messages that differ are separated by a blank line. Same rule as the terminal. The real AcpServer and framing, a fake
// backend that streams the run's messages as the runtime does (each message starts with newMessage).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LineReader } from '../framing';
import { AcpServer } from '../server/server';
import { BackendError, type CodopticBackend } from '../server/backend';

type Message = Array<{ delta: string; newMessage?: boolean }>;

/** A backend whose one run streams the given messages, then completes. */
function backendStreaming(messages: Message[]): CodopticBackend {
  return {
    async probe() {},
    async startTurn(body, signal) {
      void body;
      const encoder = new TextEncoder();
      return new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (event: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          send({ type: 'structured_event', event: { type: 'run.created', runId: 'run:turn:1', payload: {} } });
          for (const message of messages) for (const piece of message) send({ type: 'text_delta', ...piece });
          send({ type: 'structured_event', event: { type: 'run.completed', runId: 'run:turn:1', payload: {} } });
          if (!signal.aborted) controller.close();
        },
      });
    },
    async scopeOf() {
      return 'action' as const;
    },
    async decide() {
      throw new BackendError('failed', 'No approval is waiting.');
    },
    async cancel() {},
    async creds() {
      return { providerId: 'openai', apiKey: 'test-key', model: 'test' } as never;
    },
  };
}

const dirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Runs one prompt through the editor server and returns the text the editor was sent as the agent's message. */
async function promptText(messages: Message[]): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'codoptic-acp-text-'));
  dirs.push(folder);
  const written: Array<Record<string, unknown>> = [];
  const reader = new LineReader();
  const server = new AcpServer({
    backend: backendStreaming(messages),
    write: (chunk) => {
      for (const piece of chunk.split('\n')) if (piece) written.push(JSON.parse(piece) as Record<string, unknown>);
    },
    redact: (value) => value,
    probeMs: 200,
  });
  const feed = (text: string) => {
    for (const item of reader.push(text)) server.receive(item);
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const answerTo = (id: number) => written.find((message) => message.id === id && ('result' in message || 'error' in message));

  feed(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } })}\n`);
  await vi.waitFor(async () => expect(answerTo(1)).toBeDefined(), { timeout: 10_000, interval: 5 });
  feed(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: folder, mcpServers: [] } })}\n`);
  await vi.waitFor(() => expect(answerTo(2)).toBeDefined(), { timeout: 10_000, interval: 5 });
  const sessionId = String((answerTo(2)?.result as { sessionId?: string }).sessionId);
  feed(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'Just say OK.' }] } })}\n`);
  await vi.waitFor(() => expect(answerTo(3)).toBeDefined(), { timeout: 10_000, interval: 5 });
  await tick();
  return written
    .filter((message) => message.method === 'session/update')
    .map((message) => message.params as { update: { sessionUpdate: string; content?: { text?: string } } })
    .filter((params) => params.update.sessionUpdate === 'agent_message_chunk')
    .map((params) => params.update.content?.text ?? '')
    .join('');
}

describe('editor turn text', () => {
  it('shows a final answer that repeats the text before it once', async () => {
    expect(await promptText([[{ delta: 'OK.' }], [{ delta: 'OK.', newMessage: true }]])).toBe('OK.');
  });

  it('separates text said while working from the final answer with a blank line', async () => {
    expect(await promptText([[{ delta: 'Checking the file.' }], [{ delta: 'The file exports a equal to 1.', newMessage: true }]])).toBe(
      'Checking the file.\n\nThe file exports a equal to 1.',
    );
  });
});
