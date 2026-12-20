import { afterEach, describe, expect, it } from 'vitest';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { clearSteerQueue, peekSteerQueue } from '@/lib/code-space/runtime/steerQueue';
import { parkToolCall, resetPendingApprovals } from '@/lib/code-space/runtime/pendingToolApproval';
import { POST } from '../route';

const post = (runId: string, body: unknown) =>
  POST(new Request('http://127.0.0.1/api', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ runId }) });

afterEach(() => {
  clearRunAbort('live-run');
  clearSteerQueue('live-run');
  clearSteerQueue('dead-run');
  resetPendingApprovals();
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

describe('a message sent while the run waits for an approval (QA2 F4)', () => {
  it('is queued and the answer says it will be read after the approval, so the page can say so', async () => {
    registerRunAbort('live-run');
    parkToolCall({ toolCallId: 'tc-wait', runId: 'live-run', name: 'run_command', input: {}, createdAt: Date.now() });
    const body = (await (await post('live-run', { text: 'use the other folder' })).json()) as { message: { text: string }; waitingForApproval?: boolean };
    expect(body.waitingForApproval).toBe(true);
    expect(peekSteerQueue('live-run').map((m) => m.text)).toEqual(['use the other folder']);
  });

  it('says nothing about an approval when none is waiting', async () => {
    registerRunAbort('live-run');
    const body = (await (await post('live-run', { text: 'go on' })).json()) as { waitingForApproval?: boolean };
    expect(body.waitingForApproval).toBeUndefined();
  });
});
