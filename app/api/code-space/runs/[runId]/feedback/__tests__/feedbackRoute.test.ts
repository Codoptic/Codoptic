// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest';

const store = vi.hoisted(() => ({ list: vi.fn(), emit: vi.fn() }));
vi.mock('@/lib/code-space/runtime', () => ({ getEventStore: () => store }));

import { GET, POST } from '../route';

const ctx = { params: Promise.resolve({ runId: 'run-1' }) };
const post = (body: unknown) => POST(new Request('http://localhost/api/code-space/runs/run-1/feedback', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }), ctx);

describe('reply marks for a run', () => {
  beforeEach(() => {
    store.list.mockReset();
    store.emit.mockReset();
  });

  it('gives the mark the run holds, the same one the phone shows', async () => {
    store.list.mockResolvedValue([
      { type: 'message.assistant.completed', payload: {}, createdAt: 1 },
      { type: 'reply.feedback', payload: { rating: 'bad', reason: 'Skipped tests' }, createdAt: 9 },
    ]);
    const response = await GET(new Request('http://localhost/api/code-space/runs/run-1/feedback'), ctx);
    expect(await response.json()).toEqual({ feedback: { rating: 'bad', reason: 'Skipped tests', at: 9 } });
  });

  it('keeps a Good or Bad mark as a run event, and a bad reason only with a bad mark', async () => {
    store.list.mockResolvedValue([{ type: 'message.assistant.completed', payload: {}, createdAt: 1 }]);
    store.emit.mockResolvedValue({ type: 'reply.feedback', payload: {}, createdAt: 2 });
    const response = await post({ rating: 'bad', reason: '  Skipped tests  ' });
    expect(response.status).toBe(200);
    expect(store.emit).toHaveBeenCalledWith({ type: 'reply.feedback', runId: 'run-1', payload: { rating: 'bad', reason: 'Skipped tests' } });
    await post({ rating: 'good', reason: 'ignored' });
    expect(store.emit).toHaveBeenLastCalledWith({ type: 'reply.feedback', runId: 'run-1', payload: { rating: 'good' } });
  });

  it('clears a mark on request', async () => {
    store.list.mockResolvedValue([{ type: 'message.assistant.completed', payload: {}, createdAt: 1 }]);
    await post({ rating: 'clear' });
    expect(store.emit).toHaveBeenCalledWith({ type: 'reply.feedback', runId: 'run-1', payload: {} });
  });

  it('refuses a run with no events, so no empty log is made', async () => {
    store.list.mockResolvedValue([]);
    expect((await post({ rating: 'good' })).status).toBe(404);
    expect(store.emit).not.toHaveBeenCalled();
  });

  it('refuses a rating it does not know', async () => {
    store.list.mockResolvedValue([{ type: 'message.assistant.completed', payload: {}, createdAt: 1 }]);
    expect((await post({ rating: 'meh' })).status).toBe(400);
    expect(store.emit).not.toHaveBeenCalled();
  });
});
