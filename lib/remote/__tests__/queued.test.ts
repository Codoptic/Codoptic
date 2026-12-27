import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../inbox', () => ({ isLive: (id: string) => id === 'run:1' }));
const { clearSteerQueue, listQueuedSteer, peekSteerQueue } = await import('@/lib/code-space/runtime/steerQueue');
const { ActSchema, act } = await import('../actions');
const go = (body: Record<string, unknown>) => act(ActSchema.parse({ requestId: 'request-12345678', runId: 'run:1', ...body }), null);

describe('messages sent while it works', () => {
  beforeEach(() => clearSteerQueue('run:1'));

  it('wait for the next step, and can be changed or taken back until then', async () => {
    expect(await go({ do: 'say', text: 'use blue' })).toMatchObject({ ok: true });
    const [first] = listQueuedSteer('run:1');
    expect(await go({ do: 'queued', id: first!.id, to: 'edit', text: 'use green' })).toMatchObject({ ok: true });
    expect(listQueuedSteer('run:1')[0]?.text).toBe('use green');
    expect(await go({ do: 'queued', id: first!.id, to: 'remove' })).toMatchObject({ ok: true });
    expect(peekSteerQueue('run:1')).toEqual([]);
    expect(await go({ do: 'queued', id: first!.id, to: 'remove' })).toMatchObject({ ok: false, code: 'gone' });
  });

  it('go in at once when asked to', async () => {
    await go({ do: 'say', text: 'stop using red' });
    await go({ do: 'queued', id: listQueuedSteer('run:1')[0]!.id, to: 'now' });
    expect(peekSteerQueue('run:1')).toMatchObject([{ text: 'stop using red', mode: 'steer' }]);
    clearSteerQueue('run:1');
    await go({ do: 'say', text: 'now', now: true });
    expect(peekSteerQueue('run:1')[0]?.mode).toBe('steer');
  });
});
