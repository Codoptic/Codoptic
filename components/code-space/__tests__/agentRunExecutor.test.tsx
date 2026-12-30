import { describe, expect, it, vi } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { handleAgentEvent } from '../workspace/agentEvents';
import { createRunLifecycle } from '../workspace/runLifecycle';
import { executeRunStream } from '../workspace/agentRunExecutor';
import { makeEnv, sse, structured } from './support/runStreamEnv';

const text = (delta: string): AgentSSEEvent => ({ type: 'text_delta', delta });

describe('handleAgentEvent text coalescing', () => {
  it('creates the assistant message at once, then appends buffered deltas once per frame', () => {
    const env = makeEnv();
    handleAgentEvent(text('Hel'), env.deps, env.state);
    expect(env.getSession().messages.map((m) => m.content)).toEqual(['Hel']);
    const patchesAfterFirst = env.patchSessionSpy.mock.calls.length;
    for (const token of ['lo', ' wor', 'ld']) handleAgentEvent(text(token), env.deps, env.state);
    // Nothing flushed yet, and token events never touch run feed / session patches.
    expect(env.getSession().messages[0]?.content).toBe('Hel');
    expect(env.patchSessionSpy.mock.calls.length).toBe(patchesAfterFirst);
    env.sched.frame();
    expect(env.getSession().messages[0]?.content).toBe('Hello world');
  });

  it('flushes pending text before a later event so ordering is preserved', () => {
    const env = makeEnv();
    handleAgentEvent(text('a'), env.deps, env.state);
    handleAgentEvent(text('b'), env.deps, env.state);
    handleAgentEvent({ type: 'tool_start', toolCallId: 't1', tool: 'read_file', input: { path: 'x' } }, env.deps, env.state);
    expect(env.getSession().messages.map((m) => `${m.role}:${m.content.slice(0, 7)}`)).toEqual(['assistant:ab', 'tool:Started']);
  });

  it('agent_done replaces the streamed text with the summary and marks the run terminal', () => {
    const env = makeEnv();
    handleAgentEvent(text('draft'), env.deps, env.state);
    handleAgentEvent(text(' more'), env.deps, env.state);
    handleAgentEvent({ type: 'agent_done', summary: ' Final answer ', filesChanged: [] }, env.deps, env.state);
    expect(env.getSession().messages[0]?.content).toBe('Final answer');
    expect(env.getSession().status).toBe('finalized');
    expect(env.lifecycle.terminalSeen).toBe(true);
  });
});

describe('the final summary', () => {
  it('is not added a second time when it repeats the reply that was already shown', () => {
    const env = makeEnv();
    handleAgentEvent(text('Done. Two files changed.'), env.deps, env.state);
    handleAgentEvent({ type: 'tool_start', toolCallId: 't1', tool: 'read_file', input: { path: 'x' } }, env.deps, env.state);
    handleAgentEvent({ type: 'tool_result', toolCallId: 't1', output: 'ok' } as AgentSSEEvent, env.deps, env.state);
    handleAgentEvent({ type: 'agent_done', summary: 'Done. Two files changed.', filesChanged: [] }, env.deps, env.state);
    const replies = env.getSession().messages.filter((message) => message.role === 'assistant' && message.content === 'Done. Two files changed.');
    expect(replies).toHaveLength(1);
  });
});

describe('handleAgentEvent structured events', () => {
  it('marks run.completed terminal and maps verified status', () => {
    const env = makeEnv();
    handleAgentEvent(structured('run.completed', { status: 'verified', phase: 'verified' }) as AgentSSEEvent, env.deps, env.state);
    expect(env.lifecycle.terminalSeen).toBe(true);
    expect(env.getSession()).toMatchObject({ status: 'verified', runtimeStatus: 'verified', runtimePhase: 'verified' });
  });

  it('treats run.cancelled as a cancellation, not a failure', () => {
    const env = makeEnv();
    handleAgentEvent(structured('run.cancelled', { status: 'cancelled' }) as AgentSSEEvent, env.deps, env.state);
    expect(env.getSession().status).toBe('cancelled');
    expect(env.lifecycle.failureRecorded).toBe(false);
  });

  it('records the run id from run.created and tracks approvals', () => {
    const env = makeEnv();
    handleAgentEvent(structured('run.created', {}, { runId: 'r-9' }) as AgentSSEEvent, env.deps, env.state);
    expect(env.getRunId()).toBe('r-9');
    handleAgentEvent(
      structured('tool.approval.required', { toolCallId: 'c1', tool: 'run_command', input: { command: 'npm', args: ['i'] } }, { runId: 'r-9' }) as AgentSSEEvent,
      env.deps,
      env.state,
    );
    expect(env.getApprovals()).toHaveLength(1);
  });

  it('agent_error fails the run once', () => {
    const env = makeEnv();
    handleAgentEvent({ type: 'agent_error', message: 'boom', recoverable: false }, env.deps, env.state);
    handleAgentEvent({ type: 'agent_error', message: 'boom again', recoverable: false }, env.deps, env.state);
    expect(env.getSession().status).toBe('blocked');
    expect(env.getSession().messages.filter((m) => m.role === 'system')).toHaveLength(1);
  });
});

describe('executeRunStream', () => {
  const noSleep = async () => undefined;

  function run(env: ReturnType<typeof makeEnv>, extra: Partial<Parameters<typeof executeRunStream>[0]> = {}) {
    return executeRunStream({
      lifecycle: env.lifecycle,
      deps: env.deps,
      state: env.state,
      openInitial: async () => sse([]),
      openResume: async () => sse([]),
      getRunId: env.getRunId,
      signal: env.abortCtrl.signal,
      readError: async () => 'bad request',
      sleep: noSleep,
      random: () => 0,
      ...extra,
    });
  }

  it('completes normally and releases ownership', async () => {
    const env = makeEnv();
    await run(env, {
      openInitial: async () => sse([{ id: '1', data: structured('run.created', {}, { runId: 'r1', sequence: 1 }) }, { data: { type: 'agent_done', summary: 'ok', filesChanged: [] } }]),
    });
    expect(env.getSession().status).toBe('finalized');
    expect(env.running).toEqual([false]);
    expect(env.refs.token.current).toBeNull();
  });

  it('reconnects with the last event id after a drop and completes from replayed events', async () => {
    const env = makeEnv();
    const openResume = vi.fn(async (_runId: string, _lastEventId: string | null) =>
      sse([{ id: '2', data: { id: 'e2', type: 'run.completed', runId: 'r1', payload: { status: 'verified', phase: 'verified' }, createdAt: 2, sequence: 2 } }], { hang: true }),
    );
    await run(env, {
      openInitial: async () => sse([{ id: '1', data: structured('run.created', {}, { runId: 'r1', sequence: 1 }) }], { failAfter: true }),
      openResume,
    });
    expect(openResume).toHaveBeenCalledWith('r1', '1', env.abortCtrl.signal);
    expect(env.getSession().status).toBe('verified');
    expect(env.getSession().messages.some((m) => m.content.includes('⚠'))).toBe(false);
    expect(env.connections).toContainEqual(expect.objectContaining({ kind: 'reconnecting', attempt: 1 }));
    expect(env.connections.at(-1)).toBeNull();
    expect(env.running).toEqual([false]);
  });

  it('offers Try again, not a failure, after the retry budget is exhausted', async () => {
    const env = makeEnv();
    const openResume = vi.fn(async () => {
      throw new Error('connection refused');
    });
    await run(env, {
      openInitial: async () => sse([{ id: '1', data: structured('run.created', {}, { runId: 'r1', sequence: 1 }) }], { failAfter: true }),
      openResume,
      policy: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1 },
    });
    expect(openResume).toHaveBeenCalledTimes(3);
    // The server never said the run is gone, so the session stays reattachable instead of showing a failure.
    expect(env.getSession().status).toBe('interrupted');
    expect(env.getSession().connectionLost).toBe(true);
    const warning = env.getSession().messages.find((m) => m.role === 'system');
    expect(warning?.content).toContain('Try again');
    expect(env.running).toEqual([false]);
  });

  it('without a run id there is nothing to resume and the old message is kept', async () => {
    const env = makeEnv();
    const openResume = vi.fn();
    await run(env, { openInitial: async () => sse([{ data: { type: 'text_delta', delta: 'x' } }]), openResume });
    expect(openResume).not.toHaveBeenCalled();
    expect(env.getSession().messages.find((m) => m.role === 'system')?.content).toContain('ended without a terminal completion event');
  });

  it('a user stop ends as cancelled with no error message', async () => {
    const env = makeEnv();
    const promise = run(env, { openInitial: async () => sse([{ data: { type: 'text_delta', delta: 'x' } }], { hang: true }) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    env.lifecycle.markCancelledByUser();
    env.abortCtrl.abort();
    env.lifecycle.finishCancelled();
    await promise;
    expect(env.getSession().status).toBe('cancelled');
    expect(env.getSession().runtimeStatus).toBe('cancelled');
    expect(env.getSession().messages.some((m) => m.role === 'system')).toBe(false);
    expect(env.running).toEqual([false]);
  });

  it('an unexpected abort (not a user stop) is still reported', async () => {
    const env = makeEnv();
    const promise = run(env, { openInitial: async () => sse([], { hang: true }) });
    await new Promise((resolve) => setTimeout(resolve, 10));
    env.abortCtrl.abort();
    await promise;
    expect(env.getSession().status).toBe('blocked');
    expect(env.getSession().messages.find((m) => m.role === 'system')?.content).toContain('aborted');
  });

  it('surfaces an HTTP error from the initial request without retrying it', async () => {
    const env = makeEnv();
    const openInitial = vi.fn(async () => new Response('x', { status: 500 }));
    await run(env, { openInitial });
    expect(openInitial).toHaveBeenCalledOnce();
    expect(env.getSession().messages.find((m) => m.role === 'system')?.content).toContain('bad request');
  });

  it('counts malformed frames and tells the user', async () => {
    const env = makeEnv();
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {broken\n\n'));
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'agent_done', summary: '', filesChanged: [] })}\n\n`));
        controller.close();
      },
    });
    await run(env, { openInitial: async () => new Response(body) });
    expect(env.getSession().messages.some((m) => m.content.includes('1 unreadable message'))).toBe(true);
    expect(env.getSession().status).toBe('finalized');
  });

  it('a stale run (token replaced) does not mutate state or flip running', async () => {
    const env = makeEnv();
    env.refs.token.current = 'run:other';
    await run(env, { openInitial: async () => sse([{ data: { type: 'agent_done', summary: 'late', filesChanged: [] } }]) });
    expect(env.getSession().messages).toHaveLength(0);
    expect(env.running).toEqual([]);
  });
});

describe('build watchdog', () => {
  it('fails a plan build that never produces a terminal event', () => {
    vi.useFakeTimers();
    try {
      const env = makeEnv({ buildPlanPath: 'plan.md' });
      const lifecycle = createRunLifecycle({
        token: 'run:1',
        sessionId: env.deps.sessionId,
        abortCtrl: env.abortCtrl,
        refs: env.refs,
        setAgentRunning: () => undefined,
        setConnection: () => undefined,
        patchSession: env.deps.patchSession,
        appendSessionMessage: env.deps.appendSessionMessage,
        buildPlanPath: 'plan.md',
        watchdogMs: 1000,
        setTimer: (cb, ms) => setTimeout(cb, ms),
        clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      });
      lifecycle.armWatchdog();
      vi.advanceTimersByTime(1001);
      expect(env.abortCtrl.signal.aborted).toBe(true);
      expect(env.getSession().messages.find((m) => m.role === 'system')?.content).toContain('Build timed out');
      expect(env.getSession().status).toBe('blocked');
    } finally {
      vi.useRealTimers();
    }
  });
});
