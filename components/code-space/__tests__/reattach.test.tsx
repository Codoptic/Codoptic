import { describe, expect, it, vi } from 'vitest';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import { INTERRUPTED_NOTICE, executeRunStream } from '../workspace/agentRunExecutor';
import { createSession } from '../workspace/helpers';
import { isInFlightSession, latestRunId, selectOrphanedInFlightSessions, selectReattachCandidates } from '../workspace/reattach';
import { makeEnv, sse, storedEvent as structured } from './support/runStreamEnv';

function inFlightSession(overrides: Partial<CodeSpaceAgentSession> = {}): CodeSpaceAgentSession {
  const session = createSession('p1');
  return {
    ...session,
    status: 'reviewing',
    runtimePhase: 'diff_review_emitted',
    runtimeStatus: 'running',
    messages: [{ id: 'u1', role: 'user', content: 'do it', createdAt: 1, metadata: { runId: 'run-1' } } as never],
    runFeed: [{ id: 'f1', kind: 'progress', title: 'Proposing patch', status: 'running', createdAt: 1 }],
    ...overrides,
  };
}

const noSleep = async () => undefined;

function reattachRun(env: ReturnType<typeof makeEnv>, openResume: (runId: string, lastEventId: string | null) => Promise<Response>, extra: Partial<Parameters<typeof executeRunStream>[0]> = {}) {
  const sequences: number[] = [];
  const promise = executeRunStream({
    lifecycle: env.lifecycle,
    deps: env.deps,
    state: env.state,
    signal: env.abortCtrl.signal,
    getRunId: () => 'run-1',
    readError: async () => 'bad',
    openResume: (runId, lastEventId) => openResume(runId, lastEventId),
    reattach: { initialLastEventId: '0', abortCtrl: env.abortCtrl },
    onSequence: (sequence) => sequences.push(sequence),
    sleep: noSleep,
    random: () => 0,
    ...extra,
  });
  return { promise, sequences };
}

describe('reattach to an in-flight run', () => {
  it('replays structured events to the real terminal state and stops at the terminal event', async () => {
    const env = makeEnv({ session: inFlightSession() });
    const calls: Array<string | null> = [];
    const { promise, sequences } = reattachRun(env, async (_id, lastEventId) => {
      calls.push(lastEventId);
      return sse(
        [
          { id: '1', data: structured('run.created', {}, { runId: 'run-1', sequence: 1 }) },
          { id: '2', data: structured('plan.updated', { phase: 'validating', state: { status: 'running' } }, { runId: 'run-1', sequence: 2 }) },
          { id: '3', data: structured('run.completed', { status: 'verified', phase: 'verified' }, { runId: 'run-1', sequence: 3 }) },
        ],
        { hang: true },
      );
    });
    await promise; // would never resolve if the open resume stream were not abandoned at run.completed
    expect(calls).toEqual(['0']);
    expect(sequences).toEqual([1, 2, 3]);
    expect(env.getSession()).toMatchObject({ status: 'verified', runtimeStatus: 'verified', runtimePhase: 'verified' });
    expect(env.getSession().messages.filter((m) => m.role === 'system')).toHaveLength(0);
    expect(env.running).toEqual([false]);
    expect(env.refs.token.current).toBeNull();
  });

  it('resumes from the stored cursor', async () => {
    const env = makeEnv({ session: inFlightSession() });
    const calls: Array<string | null> = [];
    const { promise } = reattachRun(
      env,
      async (_id, lastEventId) => {
        calls.push(lastEventId);
        return sse([{ id: '8', data: structured('run.completed', { status: 'needs_review', phase: 'needs_review' }, { runId: 'run-1', sequence: 8 }) }], { hang: true });
      },
      { reattach: { initialLastEventId: '7', abortCtrl: env.abortCtrl } },
    );
    await promise;
    expect(calls).toEqual(['7']);
    expect(env.getSession().status).toBe('needs_review');
  });

  it('a replayed cancellation settles to cancelled and a replayed failure to blocked', async () => {
    const cancelled = makeEnv({ session: inFlightSession() });
    await reattachRun(cancelled, async () => sse([{ id: '2', data: structured('run.cancelled', { status: 'cancelled' }, { runId: 'run-1', sequence: 2 }) }], { hang: true })).promise;
    expect(cancelled.getSession()).toMatchObject({ status: 'cancelled', runtimeStatus: 'cancelled' });

    const failed = makeEnv({ session: inFlightSession() });
    await reattachRun(failed, async () => sse([{ id: '2', data: structured('run.failed', { message: 'model crashed' }, { runId: 'run-1', sequence: 2 }) }], { hang: true })).promise;
    expect(failed.getSession().status).toBe('blocked');
  });

  it('an unrecognised completion status still clears the in-flight state', async () => {
    const env = makeEnv({ session: inFlightSession() });
    await reattachRun(env, async () => sse([{ id: '2', data: structured('run.completed', {}, { runId: 'run-1', sequence: 2 }) }], { hang: true })).promise;
    expect(env.getSession().status).toBe('finalized');
    expect(env.getSession().runtimeStatus).toBeUndefined();
  });

  it('404 sets the session to interrupted with a one-line notice and does not retry', async () => {
    const env = makeEnv({ session: inFlightSession() });
    const open = vi.fn(async () => new Response('missing', { status: 404 }));
    await reattachRun(env, open).promise;
    expect(open).toHaveBeenCalledTimes(1);
    const session = env.getSession();
    expect(session.status).toBe('interrupted');
    expect(session.runtimePhase).toBe('interrupted');
    expect(session.runtimeStatus).toBeUndefined();
    expect(session.runFeed?.[0]?.status).toBe('warning');
    const notices = session.messages.filter((m) => m.role === 'system');
    expect(notices.map((m) => m.content)).toEqual([`⚠ ${INTERRUPTED_NOTICE}`]);
    expect(env.running).toEqual([false]);
  });

  it('an exhausted retry budget interrupts instead of leaving the session running', async () => {
    const env = makeEnv({ session: inFlightSession() });
    const open = vi.fn(async () => new Response('down', { status: 503 }));
    await reattachRun(env, open, { policy: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 } }).promise;
    expect(open).toHaveBeenCalledTimes(3); // the immediate attempt plus two retries
    expect(env.getSession().status).toBe('interrupted');
  });

  it('a stream that closes without a terminal event is interrupted once retries run out', async () => {
    const env = makeEnv({ session: inFlightSession() });
    await reattachRun(env, async () => sse([]), { policy: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } }).promise;
    expect(env.getSession().status).toBe('interrupted');
  });

  it('an unknown run (empty, never-closing replay with no cursor) is interrupted after the empty-replay window', async () => {
    const env = makeEnv({ session: inFlightSession() });
    let fire: (() => void) | null = null;
    const { promise } = reattachRun(env, async () => sse([], { hang: true }), {
      reattach: {
        initialLastEventId: null,
        emptyReplayTimeoutMs: 5000,
        abortCtrl: env.abortCtrl,
        setTimer: (cb) => {
          fire = cb;
          return 1;
        },
        clearTimer: () => undefined,
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(fire).not.toBeNull();
    fire!();
    await promise;
    expect(env.getSession().status).toBe('interrupted');
    expect(env.getSession().messages.some((m) => m.content.includes(INTERRUPTED_NOTICE))).toBe(true);
  });

  it('any replayed event disarms the empty-replay timer', async () => {
    const env = makeEnv({ session: inFlightSession() });
    const cleared = vi.fn();
    const { promise } = reattachRun(
      env,
      async () => sse([{ id: '1', data: structured('run.completed', { status: 'verified', phase: 'verified' }, { runId: 'run-1', sequence: 1 }) }], { hang: true }),
      { reattach: { initialLastEventId: null, emptyReplayTimeoutMs: 5000, abortCtrl: env.abortCtrl, setTimer: () => 7, clearTimer: cleared } },
    );
    await promise;
    expect(cleared).toHaveBeenCalledWith(7);
    expect(env.getSession().status).toBe('verified');
  });
});

describe('selecting sessions to reattach', () => {
  it('picks in-flight sessions that have a run id, with the stored cursor', () => {
    const s = inFlightSession({ runCursor: { runId: 'run-1', sequence: 12 } });
    expect(selectReattachCandidates([s], new Set())).toEqual([{ session: s, runId: 'run-1', lastEventId: '12' }]);
    const noCursor = inFlightSession();
    expect(selectReattachCandidates([noCursor], new Set())[0]?.lastEventId).toBe('0');
    const staleCursor = inFlightSession({ runCursor: { runId: 'older-run', sequence: 99 } });
    expect(selectReattachCandidates([staleCursor], new Set())[0]?.lastEventId).toBe('0');
  });

  it('follows a session that lost its connection again on page load, once, and on request after that', () => {
    const lost = inFlightSession({ status: 'interrupted', runtimeStatus: undefined, connectionLost: true, runCursor: { runId: 'run-1', sequence: 7 } });
    expect(isInFlightSession(lost)).toBe(true);
    // A reload follows it again by itself, from the last event seen.
    expect(selectReattachCandidates([lost], new Set())).toEqual([{ session: lost, runId: 'run-1', lastEventId: '7' }]);
    // Already tried this page load: only Try again (forced) follows it again.
    expect(selectReattachCandidates([lost], new Set([lost.id]))).toEqual([]);
    expect(selectReattachCandidates([lost], new Set([lost.id]), new Set([lost.id]))).toEqual([{ session: lost, runId: 'run-1', lastEventId: '7' }]);
    // A forced id never revives a session the server said is gone (no flag).
    const gone = inFlightSession({ status: 'interrupted', runtimeStatus: undefined, runCursor: { runId: 'run-1', sequence: 7 } });
    expect(selectReattachCandidates([gone], new Set(), new Set([gone.id]))).toEqual([]);
    // Nor a session that moved on (a new message, a finished run).
    const moved = inFlightSession({ status: 'verified', runtimeStatus: 'verified', connectionLost: true });
    expect(selectReattachCandidates([moved], new Set(), new Set([moved.id]))).toEqual([]);
  });

  it('never selects terminal, parked or archived sessions', () => {
    for (const status of ['verified', 'needs_review', 'cancelled', 'blocked', 'interrupted', 'idle', 'waiting_review'] as const) {
      expect(isInFlightSession(inFlightSession({ status, runtimeStatus: undefined })), status).toBe(false);
    }
    expect(isInFlightSession(inFlightSession({ archived: true }))).toBe(false);
    expect(selectReattachCandidates([inFlightSession({ status: 'verified', runtimeStatus: 'verified' })], new Set())).toEqual([]);
  });

  it('still follows a finalised session whose runtime says running (run.completed not yet seen)', () => {
    expect(isInFlightSession(inFlightSession({ status: 'finalized', runtimeStatus: 'running' }))).toBe(true);
    expect(isInFlightSession(inFlightSession({ status: 'finalized', runtimeStatus: undefined }))).toBe(false);
  });

  it('skips sessions already attempted this page load', () => {
    const s = inFlightSession();
    expect(selectReattachCandidates([s], new Set([s.id]))).toEqual([]);
    expect(selectOrphanedInFlightSessions([s], new Set([s.id]))).toEqual([]);
  });

  it('treats an in-flight session without a run id as orphaned, not as a candidate', () => {
    const s = inFlightSession({ messages: [{ id: 'u1', role: 'user', content: 'hi', createdAt: 1 }] });
    expect(latestRunId(s)).toBeNull();
    expect(selectReattachCandidates([s], new Set())).toEqual([]);
    expect(selectOrphanedInFlightSessions([s], new Set())).toEqual([s]);
  });

  it('uses the newest run id when a session ran more than once', () => {
    const s = inFlightSession({
      messages: [
        { id: 'u1', role: 'user', content: 'a', createdAt: 1, metadata: { runId: 'old' } } as never,
        { id: 'a1', role: 'assistant', content: 'x', createdAt: 2 },
        { id: 'u2', role: 'user', content: 'b', createdAt: 3, metadata: { runId: 'new' } } as never,
      ],
    });
    expect(latestRunId(s)).toBe('new');
  });
});
