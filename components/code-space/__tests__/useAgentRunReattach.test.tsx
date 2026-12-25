import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

vi.mock('@/lib/code-space/persistence', async () => {
  const actual = await vi.importActual<typeof import('@/lib/code-space/persistence')>('@/lib/code-space/persistence');
  return {
    ...actual,
    saveCodeSpaceSession: vi.fn(async () => undefined),
    deleteCodeSpaceSession: vi.fn(async () => undefined),
    flushCodeSpaceSessionWrites: vi.fn(async () => undefined),
  };
});

import { useAgentRun } from '../workspace/useAgentRun';
import { useSessionStore } from '../workspace/useSessionStore';
import { createSession } from '../workspace/helpers';
import { sse, storedEvent } from './support/runStreamEnv';

let root: Root | null = null;
let api!: { store: ReturnType<typeof useSessionStore>; run: ReturnType<typeof useAgentRun> };

function Harness() {
  const store = useSessionStore();
  const [, setNoop] = useState(0);
  void setNoop;
  const run = useAgentRun({
    activeProject: null,
    agentMode: 'code',
    tabs: [],
    codeSpaceInstruction: '',
    provider: { provider: 'openai', model: 'm' } as never,
    diffConfirmation: null,
    executionPolicyRef: { current: 'manual' as never },
    scaleProfileRef: { current: 'deep' },
    sessionStore: store,
    ensureSession: () => createSession(null),
    sessions: store.sessions,
    activeSessionId: null,
    getProject: () => null,
    setActiveSessionId: () => undefined,
    setPendingDiffs: () => undefined,
    setAgentChangesets: () => undefined,
    setDiffConfirmation: () => undefined,
    setActiveProjectKnowledgeGraph: () => undefined,
    setAgentMode: () => undefined,
    settleReviews: vi.fn(async () => []),
    applyPendingDiff: async () => undefined,
    refreshGitStatus: async () => undefined,
    request: (() => Promise.reject(new Error('unused'))) as never,
  });
  // eslint-disable-next-line react-hooks/globals -- test harness exposes hook results to assertions
  api = { store, run };
  return null;
}

function inFlight(id: string, runId: string | null, status: CodeSpaceAgentSession['status'] = 'reviewing'): CodeSpaceAgentSession {
  return {
    ...createSession('p1'),
    id,
    status,
    runtimeStatus: status === 'reviewing' ? 'running' : undefined,
    runtimePhase: status === 'reviewing' ? 'diff_review_emitted' : undefined,
    messages: [{ id: `u-${id}`, role: 'user', content: 'go', createdAt: 1, ...(runId ? { metadata: { runId } } : {}) } as never],
  };
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const statusOf = (id: string) => api.store.sessionsRef.current.find((s) => s.id === id)?.status;

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  act(() => root!.render(<Harness />));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

describe('useAgentRun.reattachInFlightSessions', () => {
  it('reattaches an in-flight session once, settles it from the replay, and ignores terminal sessions', async () => {
    const fetchMock = vi.fn(async () =>
      sse([{ id: '4', data: storedEvent('run.completed', { status: 'verified', phase: 'verified' }, { runId: 'run-a', sequence: 4 }) }], { hang: true }),
    );
    vi.stubGlobal('fetch', fetchMock);
    act(() => {
      api.store.hydrate([
        { ...inFlight('a', 'run-a'), runCursor: { runId: 'run-a', sequence: 3 } },
        inFlight('done', 'run-done', 'verified'),
        inFlight('cancelled', 'run-c', 'cancelled'),
      ]);
    });
    act(() => api.run.reattachInFlightSessions());
    expect(api.run.reattachedSessionIds).toEqual(['a']);
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/code-space/runs/run-a/stream');
    expect((init.headers as Record<string, string>)['Last-Event-ID']).toBe('3');
    expect(statusOf('a')).toBe('verified');
    expect(api.store.sessionsRef.current.find((s) => s.id === 'a')?.runCursor).toEqual({ runId: 'run-a', sequence: 4 });
    expect(api.run.reattachedSessionIds).toEqual([]);

    // A second call (e.g. StrictMode or re-render) must not reattach the same session again.
    act(() => api.run.reattachInFlightSessions());
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shows the plan and the answer of a run this page joined late, and keeps one copy of words it already had', async () => {
    const session = inFlight('late', 'run-late');
    session.messages = [...session.messages, { id: 'half', role: 'assistant', content: 'The plan', createdAt: 2 }];
    vi.stubGlobal('fetch', vi.fn(async () => sse([
      { id: '1', data: storedEvent('page.event', { type: 'plan_markdown_created', filePath: '.agent/plan.md', content: '# Plan' }, { runId: 'run-late', sequence: 1 }) },
      { id: '2', data: storedEvent('page.event', { type: 'text_delta', delta: 'The plan is ready.', whole: true }, { runId: 'run-late', sequence: 2 }) },
      { id: '3', data: storedEvent('run.completed', { status: 'verified' }, { runId: 'run-late', sequence: 3 }) },
    ])));
    act(() => api.store.hydrate([session]));
    act(() => api.run.reattachInFlightSessions());
    await flush();
    const after = api.store.sessionsRef.current[0]!;
    expect(after.planMarkdown?.content).toBe('# Plan');
    expect(after.messages.filter((message) => message.role === 'assistant').map((message) => message.content)).toEqual(['The plan is ready.']);
  });

  it('marks a session whose run the server lost as interrupted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    act(() => api.store.hydrate([inFlight('lost', 'run-lost')]));
    act(() => api.run.reattachInFlightSessions());
    await flush();
    expect(statusOf('lost')).toBe('interrupted');
    expect(api.store.sessionsRef.current[0]?.messages.at(-1)?.content).toContain('Run was interrupted; the server no longer has it.');
    expect(api.run.reattachedSessionIds).toEqual([]);
  });

  it('interrupts an in-flight session that never got a run id instead of leaving it running', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    act(() => api.store.hydrate([inFlight('orphan', null)]));
    act(() => api.run.reattachInFlightSessions());
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(statusOf('orphan')).toBe('interrupted');
  });

  it('stops following a session that is deleted while attached', async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        signal = init.signal as AbortSignal;
        return sse([], { hang: true });
      }),
    );
    act(() => api.store.hydrate([{ ...inFlight('gone', 'run-gone'), runCursor: { runId: 'run-gone', sequence: 2 } }]));
    act(() => api.run.reattachInFlightSessions());
    await flush();
    expect(signal?.aborted).toBe(false);
    await act(async () => {
      await api.store.removeSession('gone');
    });
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(api.store.sessionsRef.current).toHaveLength(0);
  });
});
