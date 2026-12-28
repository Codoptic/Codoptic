// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  phone: true,
  run: { sessionId: 's', projectRoot: '/tmp/p' } as { sessionId: string; projectRoot: string } | null,
  detail: { text: 'Read the schema', steps: [{ kind: 'said', text: 'Still reading.' }], report: 'Done.' } as { text?: string; steps?: Array<{ kind: string; text: string }>; report?: string } | null,
}));

vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({
  readRunRecord: async () => state.run,
}));
vi.mock('@/lib/remote/inbox', () => ({ isLive: () => true }));
vi.mock('@/lib/code-space/runtime/taskBoard', () => ({
  listTasks: async () => ({ running: [{ id: 'helper:r/h1', kind: 'helper', title: 'Reader', startedAt: 1, canStop: true }], finished: [] }),
  readTask: async () => state.detail,
}));

import { GET } from '../route';

beforeEach(() => {
  state.phone = true;
  state.run = { sessionId: 's', projectRoot: '/tmp/p' };
  state.detail = { text: 'Read the schema', steps: [{ kind: 'said', text: 'Still reading.' }], report: 'Done.' };
});
afterEach(() => vi.clearAllMocks());

const call = (query = '') => GET(new Request(`http://x/api/phone/runs/r1/tasks${query}`), { params: Promise.resolve({ runId: 'r1' }) });

describe('GET /api/phone/runs/[runId]/tasks', () => {
  it('refuses a caller that is not the phone', async () => {
    state.phone = false;
    expect((await call()).status).toBe(403);
  });

  it('lists what is at work', async () => {
    const answer = await call();
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ running: [expect.objectContaining({ id: 'helper:r/h1', title: 'Reader' })], finished: [] });
  });

  it('returns one helper conversation when asked for that task', async () => {
    const answer = await call('?task=helper:r/h1');
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ text: 'Read the schema', steps: [{ kind: 'said', text: 'Still reading.' }], report: 'Done.' });
  });

  it('says so when that task is no longer kept', async () => {
    state.detail = null;
    const answer = await call('?task=helper:gone');
    expect(answer.status).toBe(404);
  });

  it('streams one helper conversation when asked', async () => {
    const abort = new AbortController();
    const answer = await GET(new Request('http://x/api/phone/runs/r1/tasks?task=helper:r/h1&stream=1', { signal: abort.signal }), { params: Promise.resolve({ runId: 'r1' }) });
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = answer.body!.getReader();
    const chunk = await reader.read();
    abort.abort();
    expect(new TextDecoder().decode(chunk.value)).toContain('Still reading.');
  });
});
