// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const cancelRun = vi.fn();
vi.mock('@/lib/code-space/runtime', () => ({ RunManager: class { cancelRun = cancelRun; } }));

import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { POST } from '../route';

const post = (runId: string) => POST(new Request('http://127.0.0.1/api', { method: 'POST' }), { params: Promise.resolve({ runId }) });

afterEach(() => {
  cancelRun.mockReset();
  clearRunAbort('r1');
});

describe('POST /runs/{id}/cancel', () => {
  it('aborts a live run and succeeds even when no run record exists', async () => {
    const controller = registerRunAbort('r1');
    cancelRun.mockRejectedValue(new Error('Run not found: r1'));
    const res = await post('r1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ run: null, aborted: true });
    expect(controller.signal.aborted).toBe(true);
  });

  it('404s and reports aborted:false when nothing is live and nothing is stored', async () => {
    cancelRun.mockRejectedValue(new Error('Run not found: ghost'));
    const res = await post('ghost');
    expect(res.status).toBe(404);
    expect((await res.json()).aborted).toBe(false);
  });

  it('reports aborted:false for a stored run that is no longer live', async () => {
    cancelRun.mockResolvedValue({ id: 'r1', status: 'completed' });
    const res = await post('r1');
    expect(res.status).toBe(200);
    expect((await res.json()).aborted).toBe(false);
  });
});
