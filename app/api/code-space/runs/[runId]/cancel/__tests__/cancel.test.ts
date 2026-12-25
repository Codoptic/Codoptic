// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearRunAbort, registerRunAbort } from '@/lib/code-space/runtime/runAbortRegistry';
import { RunRecorder } from '@/lib/code-space/runtime/runIndex';
import { POST } from '../route';

const post = (runId: string) => POST(new Request('http://127.0.0.1/api', { method: 'POST' }), { params: Promise.resolve({ runId }) });
const saved = process.env.CODOPTIC_STATE_DIR;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'cancel-route-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  clearRunAbort('r1');
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true });
});

describe('POST /runs/{id}/cancel', () => {
  it('stops a live run', async () => {
    const controller = registerRunAbort('r1');
    const res = await post('r1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: true });
    expect(controller.signal.aborted).toBe(true);
  });

  it('answers 404 for a run nobody knows', async () => {
    const res = await post('ghost');
    expect(res.status).toBe(404);
    expect((await res.json()).aborted).toBe(false);
  });

  it('answers aborted:false, not an error, for a run that has just ended', async () => {
    await new RunRecorder({ runId: 'r1', sessionId: 's', projectRoot: '/p', projectName: 'p', mode: 'code', request: 'x' }).close(false);
    const res = await post('r1');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ aborted: false });
  });
});
