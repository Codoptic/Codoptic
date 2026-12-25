// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSessionThread, saveSessionThread, threadDigest } from '@/lib/code-space/runtime/sessionThreadStore';
import { POST } from '../route';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'fork-route-'));
  process.env.CODE_SPACE_SESSION_THREAD_DIR = dir;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const call = (sessionId: string, body: unknown) =>
  POST(
    new Request(`http://localhost/api/code-space/sessions/${sessionId}/fork`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }) as unknown as Parameters<typeof POST>[0],
    { params: Promise.resolve({ sessionId }) },
  );

async function seed() {
  await saveSessionThread({
    sessionId: 'orig',
    root: '/proj',
    messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'do it' }, { role: 'assistant', content: 'done' }],
    savedAt: Date.now(),
    turns: 1,
    userMessageCount: 1,
    turnMarks: [{ ordinal: 1, index: 1, digest: threadDigest('do it') }],
  });
}

describe('POST /api/code-space/sessions/[sessionId]/fork', () => {
  it('copies the thread to the new conversation and reports it carried', async () => {
    await seed();
    const response = await call('orig', { targetSessionId: 'branch', ordinal: 1, includeReply: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ carried: true });
    expect((await loadSessionThread('branch', '/proj', 2))?.messages.at(-1)?.content).toBe('done');
  });

  it('answers 200 with carried false when there is nothing to copy, so the branch still opens', async () => {
    const response = await call('none', { targetSessionId: 'branch', ordinal: 1, includeReply: false });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { carried: boolean; reason?: string };
    expect(body.carried).toBe(false);
    expect(body.reason).toBeTruthy();
  });

  it('rejects a body that is not JSON or is missing fields, with no file path in the reply', async () => {
    const notJson = await call('orig', 'not json');
    expect(notJson.status).toBe(400);
    const missing = await call('orig', { targetSessionId: 'branch' });
    expect(missing.status).toBe(400);
    expect(JSON.stringify(await missing.json())).not.toMatch(/\//);
  });

  it('rejects a branch that would reuse the original conversation id', async () => {
    const response = await call('orig', { targetSessionId: 'orig', ordinal: 1, includeReply: false });
    expect(response.status).toBe(400);
  });

  it('rejects an out-of-range message ordinal', async () => {
    const response = await call('orig', { targetSessionId: 'branch', ordinal: 0, includeReply: false });
    expect(response.status).toBe(400);
  });
});
