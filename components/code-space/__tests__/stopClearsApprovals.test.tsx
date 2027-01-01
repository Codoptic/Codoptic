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

/** The conversation on screen is 'a', so Stop applies to its run. */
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
    thinking: false,
    sessionStore: store,
    ensureSession: () => createSession(null),
    sessions: store.sessions,
    activeSessionId: 'a',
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

function inFlight(id: string, runId: string): CodeSpaceAgentSession {
  return {
    ...createSession('p1'),
    id,
    status: 'reviewing',
    runtimeStatus: 'running',
    runtimePhase: 'diff_review_emitted',
    messages: [{ id: `u-${id}`, role: 'user', content: 'go', createdAt: 1, metadata: { runId } } as never],
  };
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  root = createRoot(document.createElement('div'));
  act(() => root!.render(<Harness />));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

describe('Stop on the page clears the run\'s approval cards', () => {
  it('drops a waiting card when the person stops the run, because the stream is closed before run.cancelled arrives', async () => {
    // The run asks for a trust decision, then waits. The server's answer to the stop is the run.cancelled that the page never reads.
    const approval = storedEvent('tool.approval.required', { toolCallId: 'call-1', tool: 'trust_workspace', reason: 'Trust these files?', input: { root: '/p', files: ['AGENTS.md'] } }, { runId: 'run-a', sequence: 1 });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/cancel')) return Response.json({ aborted: true });
      return sse([{ id: '1', data: approval }], { hang: true });
    }));
    act(() => api.store.hydrate([{ ...inFlight('a', 'run-a'), runCursor: { runId: 'run-a', sequence: 0 } }]));
    act(() => api.run.reattachInFlightSessions());
    await flush();
    expect(api.run.approvalsFor('a').map((item) => item.toolCallId)).toEqual(['call-1']);

    await act(async () => {
      await api.run.handleCancelRun();
    });
    await flush();

    expect(api.run.approvalsFor('a')).toEqual([]);
    expect(api.run.pendingApprovals).toEqual([]);
  });
});
