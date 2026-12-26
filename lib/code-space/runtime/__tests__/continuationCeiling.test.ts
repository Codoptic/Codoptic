import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRuntimeRequestSchema } from '../run/schemas';
import { continueSession, saveContinuation } from '../sessionContinuation';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'continue-ceiling-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('a conversation that goes on from a phone or email', () => {
  it('starts again at no more than the operator ceiling, even when it was saved at a higher level', async () => {
    const request = AgentRuntimeRequestSchema.parse({ sessionId: 's', projectRoot: '/p', projectName: 'demo', autonomy: 'full_access_local', messages: [{ role: 'user', content: 'Build it' }] });
    await saveContinuation('r1', request);
    vi.stubEnv('CODE_SPACE_MAX_AUTONOMY', 'auto_safe_tools');
    const started: Array<{ autonomy?: string }> = [];
    const result = await continueSession('s', 'r1', 'go', async (req, emit) => {
      started.push(req);
      emit({ type: 'structured_event', event: { type: 'run.created', runId: 'r2' } } as never);
    });
    expect(result).toMatchObject({ ok: true });
    expect(started[0]?.autonomy).toBe('auto_safe_tools');
  });
});
