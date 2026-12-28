// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLiveTurnForTests, type ChatMessage, type ChatWithToolsStreamEvent } from '@/lib/agent/providers';
import { registerLiveRunThread, unregisterLiveRunThread } from '@/lib/code-space/runtime/liveRunThreads';
import { parseSideFrames, type SideStreamEvent } from '@/lib/code-space/sideQuestionStream';

const state = vi.hoisted(() => ({ phone: true }));
vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));

import { POST } from '../route';

let dir = '';
let root = '';
beforeEach(() => {
  state.phone = true;
  dir = mkdtempSync(path.join(os.tmpdir(), 'phone-side-threads-'));
  mkdirSync(path.join(process.cwd(), '.codoptic-cache'), { recursive: true });
  root = mkdtempSync(path.join(process.cwd(), '.codoptic-cache', 'phone-side-root-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = dir;
});
afterEach(() => {
  setLiveTurnForTests(null);
  unregisterLiveRunThread('run:live');
  rmSync(dir, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

const runMessages = (): ChatMessage[] => [
  { role: 'system', content: 'contract' },
  { role: 'user', content: 'Fix the login bug' },
  { role: 'assistant', content: 'Patched the session check.' },
];

function registerLive() {
  registerLiveRunThread({
    runId: 'run:live',
    sessionId: 'session-live',
    root,
    providerId: 'openai',
    model: 'test-model',
    apiKey: 'test-key',
    exportThread: () => runMessages(),
  });
}

function call(runId: string, body: unknown): Promise<Response> {
  return POST(
    new Request(`http://localhost/api/phone/runs/${runId}/side`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ runId }) },
  );
}

async function readEvents(response: Response): Promise<SideStreamEvent[]> {
  return parseSideFrames(await response.text()).events;
}

describe('POST /api/phone/runs/[runId]/side', () => {
  it('refuses a caller that is not the phone', async () => {
    state.phone = false;
    expect((await call('run:live', { question: 'What changed?' })).status).toBe(403);
  });

  it('streams an answer for a live run without a provider key from the phone', async () => {
    registerLive();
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
  });

  it('refuses an empty question', async () => {
    registerLive();
    expect((await call('run:live', { question: '   ' })).status).toBe(400);
  });
});
