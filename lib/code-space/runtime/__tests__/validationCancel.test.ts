// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { abortRun, getRunAbortSignal } from '../runAbortRegistry';

let seen: { live: boolean; signal?: AbortSignal } = { live: false };
vi.mock('../run/validationPhase', () => ({
  resumeValidation: vi.fn(async (_host: unknown, request: { runId: string }, _emit: unknown, signal?: AbortSignal) => {
    seen = { live: Boolean(getRunAbortSignal(request.runId)), signal };
    await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
  }),
}));

import { AgentRuntime } from '../agentRuntime';

// Live UI bug: during "Confirm & validate" (minutes long) Stop answered 404 "server did not confirm the cancellation" and a steer
// answered "This run is not active", because the validation phase never registered the run. It does now.

describe('the validation phase of a run', () => {
  it('can be stopped: the run is registered while it works, and Stop reaches it', async () => {
    const emit = vi.fn();
    const done = new AgentRuntime().resumeValidation({ runId: 'run:v1', projectRoot: '/tmp/x' } as never, emit);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.live).toBe(true);
    expect(abortRun('run:v1', 'Run cancelled.')).toBe(true);
    await done;
    expect(seen.signal?.aborted).toBe(true);
  });

  it('is forgotten once it ends, so a later steer is refused as not active', async () => {
    const controller = new AbortController();
    const done = new AgentRuntime().resumeValidation({ runId: 'run:v2', projectRoot: '/tmp/x' } as never, vi.fn(), controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await done;
    expect(getRunAbortSignal('run:v2')).toBeUndefined();
  });
});
