import { afterEach, describe, expect, it } from 'vitest';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { clearSteerQueue, peekSteerQueue } from '@/lib/code-space/runtime/steerQueue';
import { POST } from '../route';

const post = (runId: string, body: unknown) =>
  POST(new Request('http://127.0.0.1/api', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ runId }) });

afterEach(() => {
  clearRunAbort('live-run');
  clearSteerQueue('live-run');
  clearSteerQueue('dead-run');
});

describe('POST /runs/{id}/steer', () => {
  it('404s for a run that is not active and queues nothing', async () => {
    const res = await post('dead-run', { text: 'hello' });
    expect(res.status).toBe(404);
    expect(peekSteerQueue('dead-run')).toEqual([]);
  });

  it('queues the message for an active run', async () => {
    registerRunAbort('live-run');
    const res = await post('live-run', { text: 'also add tests', mode: 'steer' });
    expect(res.status).toBe(200);
    expect(peekSteerQueue('live-run').map((m) => m.text)).toEqual(['also add tests']);
  });
});
