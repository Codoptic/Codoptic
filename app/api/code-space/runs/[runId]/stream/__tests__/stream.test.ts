// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonlEventStore } from '@/lib/code-space/runtime/eventStore';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';

let dir: string;
let store: JsonlEventStore;
vi.mock('@/lib/code-space/runtime', () => ({ getEventStore: () => store }));

import { GET } from '../route';

const get = (runId: string, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  GET(new Request('http://127.0.0.1/api', { headers, signal }), { params: Promise.resolve({ runId }) });

async function readAll(res: Response): Promise<string> {
  const reader = res.body!.getReader();
  let out = '';
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out += decoder.decode(value);
  }
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'stream-route-'));
  store = new JsonlEventStore(dir);
});
afterEach(async () => {
  clearRunAbort('r1');
  await rm(dir, { recursive: true, force: true });
});

describe('GET /runs/{id}/stream', () => {
  it('404s for a run with no events that is not live', async () => {
    expect((await get('ghost')).status).toBe(404);
  });

  it('records run.failed for a run whose process died mid-run, so the replay ends', async () => {
    await store.emit({ type: 'run.created', runId: 'r1', payload: {} });
    await store.emit({ type: 'tool.started', runId: 'r1', payload: {} });
    const ac = new AbortController();
    const res = await get('r1', {}, ac.signal);
    expect(res.status).toBe(200);
    setTimeout(() => ac.abort(), 150);
    const text = await readAll(res);
    expect(text).toContain('run.failed');
    expect(text).toContain('server restarted');
    expect((await store.list('r1')).map((e) => e.type)).toEqual(['run.created', 'tool.started', 'run.failed']);
  });

  it('does not invent an ending for a run that is still live, and does not duplicate one that finished', async () => {
    registerRunAbort('r1');
    await store.emit({ type: 'run.created', runId: 'r1', payload: {} });
    await get('r1', {}, AbortSignal.abort());
    expect((await store.list('r1')).map((e) => e.type)).toEqual(['run.created']);

    clearRunAbort('r1');
    await store.emit({ type: 'run.completed', runId: 'r1', payload: {} });
    await get('r1', {}, AbortSignal.abort());
    expect((await store.list('r1')).map((e) => e.type)).toEqual(['run.created', 'run.completed']);
  });
});
