import { describe, expect, it, vi } from 'vitest';

// A detached run is started by the server with no client holding it. The fake runtime below stays "running" until the test
// lets it finish, so the test can see that the start resolves at run.created and the run is still going afterwards.

const calls: Array<{ request: Record<string, unknown>; signal?: AbortSignal }> = [];
let finish: (() => void) | null = null;
let script: 'created' | 'error-first' = 'created';

vi.mock('@/lib/code-space/runtime/agentRuntime', () => ({
  AgentRuntime: class {
    async run(request: Record<string, unknown>, emit: (event: unknown) => void, signal?: AbortSignal) {
      calls.push({ request, signal });
      if (script === 'error-first') {
        emit({ type: 'agent_error', message: 'The model key is missing.' });
        return;
      }
      emit({ type: 'structured_event', event: { type: 'run.created', runId: 'run:1:abc' } });
      await new Promise<void>((resolve) => (finish = resolve));
    }
  },
}));

const { startDetachedRun } = await import('@/lib/code-space/runtime/detachedRun');

describe('startDetachedRun', () => {
  it('resolves with the run id at run.created and leaves the run going', async () => {
    script = 'created';
    const started = await startDetachedRun({ projectRoot: '/tmp/project', projectName: 'project', prompt: 'Add a test', mode: 'code' });
    expect(started).toEqual({ ok: true, runId: 'run:1:abc' });
    expect(finish).not.toBeNull();
    expect(calls.at(-1)!.request).toMatchObject({ mode: 'code', apiKey: '', autonomy: 'auto_safe_tools', projectRoot: '/tmp/project' });
    expect(calls.at(-1)!.signal).toBeDefined();
    finish!();
  });

  it('never takes autonomy from the caller: a goal is passed through, nothing else is', async () => {
    script = 'created';
    await startDetachedRun({ projectRoot: '/tmp/project', projectName: 'project', prompt: 'Keep going', mode: 'code', goal: { condition: 'tests pass', maxHours: 1 } });
    const request = calls.at(-1)!.request;
    expect(request.autonomy).toBe('auto_safe_tools');
    expect(request.goal).toEqual({ condition: 'tests pass', maxHours: 1 });
    finish!();
  });

  it('reviews each change when the phone asked for that', async () => {
    script = 'created';
    await startDetachedRun({ projectRoot: '/tmp/project', projectName: 'project', prompt: 'Add a test', mode: 'code', autonomy: 'suggest_only' });
    expect(calls.at(-1)!.request.autonomy).toBe('suggest_only');
    finish!();
  });

  it('reports a failure that happens before the run exists', async () => {
    script = 'error-first';
    const started = await startDetachedRun({ projectRoot: '/tmp/project', projectName: 'project', prompt: 'Add a test', mode: 'ask' });
    expect(started).toEqual({ ok: false, error: 'The model key is missing.' });
  });

  it('answers when the request itself is refused, instead of leaving the caller waiting', async () => {
    const started = await startDetachedRun({ projectRoot: '/tmp/project', projectName: 'project', prompt: 'Add a test', mode: 'nonsense' as 'ask' });
    expect(started.ok).toBe(false);
  });
});

describe('startDetachedRun with a copy stacked on a branch', () => {
  it('passes the branch the copy starts from on to the run', async () => {
    script = 'created';
    await startDetachedRun({ projectRoot: '/tmp/project', projectName: 'project', prompt: 'Build on it', mode: 'code', ownCopy: true, copyFrom: 'feature' });
    expect(calls.at(-1)!.request).toMatchObject({ ownCopy: true, copyFrom: 'feature' });
    finish!();
  });
});
