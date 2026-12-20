import { describe, expect, it, vi } from 'vitest';
import { appendCapped, TERMINAL_TRUNCATION_NOTICE } from '../boundedBuffer';
import { restoreCheckpointForRun, sendCancelRequest, sendSteerRequest } from '../runRequests';

describe('appendCapped', () => {
  it('appends below the cap untouched', () => {
    expect(appendCapped('ab', 'cd', 10)).toBe('abcd');
  });

  it('keeps the newest characters and marks the cut once', () => {
    const first = appendCapped('x'.repeat(50), 'y'.repeat(30), 60);
    expect(first.length).toBe(60);
    expect(first.startsWith(TERMINAL_TRUNCATION_NOTICE)).toBe(true);
    expect(first.endsWith('y'.repeat(30))).toBe(true);
    const second = appendCapped(first, 'z'.repeat(10), 60);
    expect(second.length).toBe(60);
    expect(second.split(TERMINAL_TRUNCATION_NOTICE).length).toBe(2);
    expect(second.endsWith('z'.repeat(10))).toBe(true);
  });

  it('stays bounded over many appends', () => {
    let text = '';
    for (let i = 0; i < 1000; i += 1) text = appendCapped(text, 'line\n'.repeat(10), 500);
    expect(text.length).toBeLessThanOrEqual(500);
  });
});

describe('run requests', () => {
  it('steer reports failure with the server message', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: 'run is not active' }), { status: 409 }));
    const outcome = await sendSteerRequest('run:1', 'hi', 'queue', fetcher);
    expect(outcome).toEqual({ ok: false, error: 'run is not active' });
    expect(fetcher).toHaveBeenCalledWith('/api/code-space/runs/run%3A1/steer', expect.objectContaining({ method: 'POST' }));
  });

  it('steer reports network errors instead of throwing', async () => {
    const outcome = await sendSteerRequest('r', 'hi', 'steer', async () => {
      throw new Error('offline');
    });
    expect(outcome).toEqual({ ok: false, error: 'offline' });
  });

  it('steer passes on that the run is waiting for an approval, with the queued message id', async () => {
    const fetcher = async () => new Response(JSON.stringify({ message: { id: 'm9' }, waitingForApproval: true }));
    expect(await sendSteerRequest('r', 'hi', 'queue', fetcher)).toEqual({ ok: true, messageId: 'm9', waitingForApproval: true });
    // Absent or false stays out of the outcome, so existing callers see no change.
    expect(await sendSteerRequest('r', 'hi', 'queue', async () => new Response(JSON.stringify({ message: { id: 'm1' }, waitingForApproval: false })))).toEqual({ ok: true, messageId: 'm1' });
  });

  it('steer succeeds on ok', async () => {
    expect(await sendSteerRequest('r', 'hi', 'queue', async () => new Response('{}'))).toEqual({ ok: true });
  });

  it('cancel checks the response status', async () => {
    expect((await sendCancelRequest('r', async () => new Response('{}', { status: 200 }))).ok).toBe(true);
    const failed = await sendCancelRequest('r', async () => new Response('nope', { status: 500 }));
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('HTTP 500');
  });

  it('restore treats a run that recorded nothing as nothing to undo but other failures as errors', async () => {
    const missing = new Response(JSON.stringify({ restored: false, nothingToRestore: true, error: 'Checkpoint not found for run' }), { status: 404 });
    expect(await restoreCheckpointForRun('r', async () => missing)).toEqual({ ok: true });
    // QA pass 3 QA-03: a 404 that does not say "nothing to restore" must not let the chat be rewound over files that still carry the change.
    const unreachable = await restoreCheckpointForRun('r', async () => new Response(JSON.stringify({ restored: false, error: 'Checkpoint not found for run' }), { status: 404 }));
    expect(unreachable.ok).toBe(false);
    const unreachableRecorded = await restoreCheckpointForRun('r', async () => new Response(JSON.stringify({ restored: false, error: 'The snapshot this run recorded could not be found, so its files were not restored.' }), { status: 404 }));
    expect(unreachableRecorded.ok).toBe(false);
    expect(unreachableRecorded.error).toMatch(/not restored/);
    const failed = await restoreCheckpointForRun('r', async () => new Response(JSON.stringify({ error: 'disk full' }), { status: 500 }));
    expect(failed).toEqual({ ok: false, error: 'disk full' });
    const projectGone = await restoreCheckpointForRun('r', async () => new Response(JSON.stringify({ error: 'Project not found' }), { status: 404 }));
    expect(projectGone.ok).toBe(false);
  });
});
