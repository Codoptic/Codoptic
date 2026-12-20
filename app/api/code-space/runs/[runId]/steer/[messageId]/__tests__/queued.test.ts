import { afterEach, describe, expect, it } from 'vitest';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { clearSteerQueue, drainSteerQueue, editQueuedSteer, enqueueSteer, peekSteerQueue, removeQueuedSteer } from '@/lib/code-space/runtime/steerQueue';
import { GET as list } from '../../route';
import { DELETE, PATCH } from '../route';

const RUN = 'queued-run';
afterEach(() => {
  clearRunAbort(RUN);
  clearSteerQueue(RUN);
});

const params = (messageId: string, runId = RUN) => ({ params: Promise.resolve({ runId, messageId }) });
const patch = (messageId: string, body: unknown, runId = RUN) =>
  PATCH(new Request('http://127.0.0.1/api', { method: 'PATCH', body: JSON.stringify(body) }), params(messageId, runId));
const remove = (messageId: string, runId = RUN) => DELETE(new Request('http://127.0.0.1/api', { method: 'DELETE' }), params(messageId, runId));

describe('queued messages: edit and remove while they wait', () => {
  it('edits the text of a queued message and keeps its place in the queue', () => {
    const first = enqueueSteer(RUN, 'first', 'queue');
    enqueueSteer(RUN, 'second', 'queue');
    expect(editQueuedSteer(RUN, first.id, '  first, revised  ')).toMatchObject({ id: first.id, text: 'first, revised' });
    expect(peekSteerQueue(RUN).map((item) => item.text)).toEqual(['first, revised', 'second']);
  });

  it('removes a queued message, and a delivered, steering or unknown one is not found', () => {
    const queued = enqueueSteer(RUN, 'later', 'queue');
    const steering = enqueueSteer(RUN, 'now', 'steer');
    expect(editQueuedSteer(RUN, steering.id, 'changed')).toBe('not_queued');
    expect(removeQueuedSteer(RUN, steering.id)).toBe('not_queued');
    expect(removeQueuedSteer(RUN, 'nope')).toBe('not_found');
    expect(removeQueuedSteer(RUN, queued.id)).toBe('removed');
    drainSteerQueue(RUN);
    expect(editQueuedSteer(RUN, queued.id, 'too late')).toBe('not_found');
  });

  it('refuses an empty edit and leaves the text as it was', () => {
    const queued = enqueueSteer(RUN, 'keep me', 'queue');
    expect(editQueuedSteer(RUN, queued.id, '   ')).toBe('empty');
    expect(peekSteerQueue(RUN)[0]!.text).toBe('keep me');
  });
});

describe('the queued-message routes', () => {
  it('lists what waits, and only the queue-mode messages', async () => {
    registerRunAbort(RUN);
    enqueueSteer(RUN, 'one', 'queue');
    enqueueSteer(RUN, 'two', 'steer');
    const res = await list(new Request('http://127.0.0.1/api'), { params: Promise.resolve({ runId: RUN }) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { messages: Array<{ text: string }> }).messages.map((message) => message.text)).toEqual(['one']);
  });

  it('PATCH edits, DELETE removes, and both 404 once the message was delivered or the run is not live', async () => {
    registerRunAbort(RUN);
    const queued = enqueueSteer(RUN, 'draft', 'queue');
    const edited = await patch(queued.id, { text: 'final wording' });
    expect(edited.status).toBe(200);
    expect(peekSteerQueue(RUN)[0]!.text).toBe('final wording');
    expect((await patch(queued.id, { text: '' })).status).toBe(400);
    expect((await patch(queued.id, {})).status).toBe(400);
    expect((await remove(queued.id)).status).toBe(200);
    expect(peekSteerQueue(RUN)).toEqual([]);
    expect((await remove(queued.id)).status).toBe(404);
    const late = enqueueSteer(RUN, 'delivered', 'queue');
    drainSteerQueue(RUN);
    expect((await patch(late.id, { text: 'x' })).status).toBe(404);
    clearRunAbort(RUN);
    expect((await remove('anything')).status).toBe(404);
  });
});
