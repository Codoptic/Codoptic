// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLiveTurnForTests, type ChatMessage, type ChatWithToolsStreamEvent } from '@/lib/agent/providers';
import { RunRecorder } from '@/lib/code-space/runtime/runIndex';
import { registerLiveRunThread, unregisterLiveRunThread } from '@/lib/code-space/runtime/liveRunThreads';
import { loadSessionThread, saveSessionThread } from '@/lib/code-space/runtime/sessionThreadStore';
import { parseSideFrames, type SideStreamEvent } from '@/lib/code-space/sideQuestionStream';
import { SIDE_MAX_IN_FLIGHT_PER_RUN } from '@/lib/code-space/runtime/sideQuestion';
import { POST } from '../route';

let dir = '';
let root = '';
const savedState = process.env.CODOPTIC_STATE_DIR;
beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'side-route-threads-'));
  // The path guard refuses system temp folders (/var on macOS), so the project folder sits under the repo's cache folder.
  mkdirSync(path.join(process.cwd(), '.codoptic-cache'), { recursive: true });
  root = mkdtempSync(path.join(process.cwd(), '.codoptic-cache', 'side-route-root-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = dir;
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  // A run that has ended, as the runtime records it. The route once looked in a store no run is written to (QA C, F1).
  await new RunRecorder({ runId: 'run:saved', sessionId: 'session-saved', projectRoot: root, projectName: 'p', mode: 'code', request: 'Fix the login bug' }).close(false);
});
afterEach(() => {
  setLiveTurnForTests(null);
  unregisterLiveRunThread('run:live');
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  rmSync(dir, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

const runMessages = (): ChatMessage[] => [
  { role: 'system', content: 'contract' },
  { role: 'user', content: 'Fix the login bug' },
  { role: 'assistant', content: 'Patched the session check.' },
];

function call(runId: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return POST(
    new Request(`http://localhost/api/code-space/runs/${runId}/side`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal,
    }) as unknown as Parameters<typeof POST>[0],
    { params: Promise.resolve({ runId }) },
  );
}

async function readEvents(response: Response): Promise<SideStreamEvent[]> {
  const text = await response.text();
  return parseSideFrames(text).events;
}

function registerLive(messages: ChatMessage[]) {
  registerLiveRunThread({
    runId: 'run:live',
    sessionId: 'session-live',
    root,
    providerId: 'openai',
    model: 'test-model',
    apiKey: 'test-key',
    exportThread: () => messages.map((message) => ({ ...message })),
  });
}

describe('POST /api/code-space/runs/[runId]/side', () => {
  it('streams an answer for a live run and leaves that run’s conversation as it was', async () => {
    const messages = runMessages();
    const before = JSON.stringify(messages);
    registerLive(messages);
    setLiveTurnForTests(async function* (): AsyncGenerator<ChatWithToolsStreamEvent> {
      yield { type: 'text_delta', delta: 'It checks the ' };
      yield { type: 'text_delta', delta: 'session cookie.' };
    });
    const response = await call('run:live', { question: 'What did it change?' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = await readEvents(response);
    expect(events[0]).toEqual({ type: 'source', source: 'live', omittedMessages: 0 });
    expect(events.filter((event) => event.type === 'delta').map((event) => (event as { delta: string }).delta).join('')).toBe('It checks the session cookie.');
    expect(events.at(-1)).toEqual({ type: 'done' });
    expect(JSON.stringify(messages)).toBe(before);
  });

  it('answers a run that has ended from its saved conversation, and says so', async () => {
    await saveSessionThread({ sessionId: 'session-saved', root, messages: runMessages(), savedAt: Date.now(), turns: 1 });
    setLiveTurnForTests(async function* (): AsyncGenerator<ChatWithToolsStreamEvent> {
      yield { type: 'final', turn: { text: 'It patched the session check.', toolCalls: [], stopReason: 'end_turn' } as never };
    });
    const response = await call('run:saved', {
      question: 'What was patched?',
      sessionId: 'session-saved',
      projectRoot: root,
      providerId: 'openai',
      model: 'test-model',
      apiKey: 'test-key',
    });
    expect(response.status).toBe(200);
    const events = await readEvents(response);
    expect(events[0]).toEqual({ type: 'source', source: 'saved', omittedMessages: 0 });
    expect(events).toContainEqual({ type: 'delta', delta: 'It patched the session check.' });
    // The saved conversation itself is not changed by a side question.
    expect((await loadSessionThread('session-saved', root))?.messages.length).toBe(3);
  });

  it('refuses a run that is not live when the conversation is not named', async () => {
    const response = await call('run:gone', { question: 'Anything?' });
    expect(response.status).toBe(404);
  });

  it('refuses a run that is not known for the named conversation', async () => {
    const response = await call('run:saved', { question: 'Anything?', sessionId: 'another-session', projectRoot: root, providerId: 'openai', apiKey: 'k' });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'That run is not known for this conversation.' });
  });

  it('refuses a saved run that has no saved conversation', async () => {
    const response = await call('run:saved', { question: 'Anything?', sessionId: 'session-saved', projectRoot: root, providerId: 'openai', apiKey: 'k' });
    expect(response.status).toBe(404);
  });

  it('refuses an empty question and an oversized one', async () => {
    registerLive(runMessages());
    expect((await call('run:live', { question: '   ' })).status).toBe(400);
    expect((await call('run:live', { question: 'x'.repeat(1_001) })).status).toBe(400);
    expect((await call('run:live', 'not json')).status).toBe(400);
  });

  it('refuses an empty project path, or one the path guard blocks', async () => {
    expect((await call('run:saved', { question: 'Q', sessionId: 'session-saved', projectRoot: '' })).status).toBe(400);
    expect((await call('run:saved', { question: 'Q', sessionId: 'session-saved', projectRoot: '/var/folders/x/y' })).status).toBe(400);
  });

  it('refuses a run that already has its side answers in progress, and frees the slot when one closes', async () => {
    registerLive(runMessages());
    // Each answer waits until its request is closed, so the slots stay taken.
    setLiveTurnForTests(async function* (_session, _messages, _tools, opts): AsyncGenerator<ChatWithToolsStreamEvent> {
      await new Promise<void>((_resolve, reject) => {
        const abort = () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (opts.signal?.aborted) abort();
        else opts.signal?.addEventListener('abort', abort, { once: true });
      });
      yield { type: 'final', turn: { text: '', toolCalls: [], stopReason: 'end_turn' } as never };
    });
    const open: Response[] = [];
    for (let index = 0; index < SIDE_MAX_IN_FLIGHT_PER_RUN; index += 1) open.push(await call('run:live', { question: `Q${index}` }));
    expect(open.every((response) => response.status === 200)).toBe(true);
    const refused = await call('run:live', { question: 'one too many' });
    expect(refused.status).toBe(429);
    // Closing one answer frees its slot for the next question.
    await open[0]!.body?.cancel();
    const next = await call('run:live', { question: 'after one closed' });
    expect(next.status).toBe(200);
    await next.body?.cancel();
    for (const response of open.slice(1)) await response.body?.cancel();
  });

  it('reports a failed model call as a plain error frame, without file paths', async () => {
    registerLive(runMessages());
    setLiveTurnForTests(async function* (): AsyncGenerator<ChatWithToolsStreamEvent> {
      throw new Error('Provider rejected the request at /Users/someone/secret/path');
    });
    const response = await call('run:live', { question: 'Q' });
    const events = await readEvents(response);
    const error = events.find((event) => event.type === 'error') as { message: string } | undefined;
    expect(error).toBeDefined();
    expect(error?.message).not.toContain('/Users/someone');
  });
});

