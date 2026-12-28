// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  detail: { text: 'Read the schema', steps: [{ kind: 'said', text: 'Still reading.' }], report: 'Done.' } as { text?: string; steps?: Array<{ kind: string; text: string }>; report?: string } | null,
}));

vi.mock('@/lib/code-space/runtime/taskBoard', () => ({
  listTasks: async () => ({ running: [{ id: 'helper:r/h1', kind: 'helper', title: 'Reader', startedAt: 1, canStop: true }], finished: [] }),
  readTask: async () => state.detail,
  messageTask: async () => ({ ok: true, text: 'sent' }),
  stopTasks: async () => true,
}));

import { GET } from '../route';

beforeEach(() => {
  state.detail = { text: 'Read the schema', steps: [{ kind: 'said', text: 'Still reading.' }], report: 'Done.' };
});
afterEach(() => vi.clearAllMocks());

const call = (query = '') => GET(new Request(`http://x/api/code-space/tasks${query}`));

describe('GET /api/code-space/tasks', () => {
  it('lists what is at work', async () => {
    const answer = await call('?sessionId=s1');
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ running: [expect.objectContaining({ id: 'helper:r/h1', title: 'Reader' })], finished: [] });
  });

  it('returns one helper conversation when asked for that task', async () => {
    const answer = await call('?sessionId=s1&task=helper:r/h1');
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ text: 'Read the schema', steps: [{ kind: 'said', text: 'Still reading.' }], report: 'Done.' });
  });

  it('streams one helper conversation when asked', async () => {
    const abort = new AbortController();
    const answer = await GET(new Request('http://x/api/code-space/tasks?sessionId=s1&task=helper:r/h1&stream=1', { signal: abort.signal }));
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = answer.body!.getReader();
    const chunk = await reader.read();
    abort.abort();
    expect(new TextDecoder().decode(chunk.value)).toContain('Still reading.');
  });
});
