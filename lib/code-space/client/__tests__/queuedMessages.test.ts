import { describe, expect, it, vi } from 'vitest';
import { editQueuedMessageRequest, removeQueuedMessageRequest, sendSteerRequest } from '../runRequests';

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('queued message requests', () => {
  it('steer returns the id of the queued message so it can be edited later', async () => {
    const fetcher = vi.fn(async () => reply({ message: { id: 'steer:r:1', text: 'hi', mode: 'queue' } }));
    expect(await sendSteerRequest('r', 'hi', 'queue', fetcher)).toEqual({ ok: true, messageId: 'steer:r:1' });
    // An answer with no message (an older server) is still a success.
    expect(await sendSteerRequest('r', 'hi', 'queue', async () => reply({}))).toEqual({ ok: true });
  });

  it('edits with PATCH and the new text, encoding both ids', async () => {
    const fetcher = vi.fn(async () => reply({ message: { id: 'steer:r:1', text: 'new' } }));
    expect(await editQueuedMessageRequest('run:1', 'steer:r:1', 'new', fetcher)).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/code-space/runs/run%3A1/steer/steer%3Ar%3A1',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ text: 'new' }) }),
    );
  });

  it('removes with DELETE', async () => {
    const fetcher = vi.fn(async () => reply({ removed: 'x' }));
    expect(await removeQueuedMessageRequest('r', 'x', fetcher)).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith('/api/code-space/runs/r/steer/x', expect.objectContaining({ method: 'DELETE' }));
  });

  it('says so when the run already read the message, and when the network fails', async () => {
    const gone = vi.fn(async () => reply({ error: 'That message was already read by the run, or the run is not active.' }, 404));
    expect(await editQueuedMessageRequest('r', 'x', 'y', gone)).toEqual({ ok: false, gone: true, error: 'That message was already read by the run, or the run is not active.' });
    expect(await removeQueuedMessageRequest('r', 'x', gone)).toMatchObject({ ok: false, gone: true });
    const offline = async () => {
      throw new Error('offline');
    };
    expect(await editQueuedMessageRequest('r', 'x', 'y', offline)).toEqual({ ok: false, error: 'offline' });
    expect(await removeQueuedMessageRequest('r', 'x', offline)).toEqual({ ok: false, error: 'offline' });
  });
});
