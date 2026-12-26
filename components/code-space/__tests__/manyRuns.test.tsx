import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { sse, structured } from './support/runStreamEnv';

let root: Root | null = null;
const pageDiffs = vi.fn();
let api!: { show: (id: string) => void; store: ReturnType<typeof useSessionStore>; run: ReturnType<typeof useAgentRun> };

const request = vi.fn(async () => ({ ok: true, messageId: 'm1' }));
function Harness() {
  const store = useSessionStore();
  const [onScreen, setOnScreen] = useState('s1');
  const run = useAgentRun({
    activeProject: { id: 'p1', name: 'p', rootPath: '/p' } as never,
    agentMode: 'code',
    tabs: [],
    codeSpaceInstruction: '',
    provider: { provider: 'openai', model: 'm' } as never,
    diffConfirmation: null,
    executionPolicyRef: { current: 'manual' as never },
    thinking: false,
    sessionStore: store,
    ensureSession: () => store.sessionsRef.current.find((item) => item.id === onScreen)!,
    sessions: store.sessions,
    activeSessionId: onScreen,
    getProject: () => null,
    setActiveSessionId: () => undefined,
    setPendingDiffs: pageDiffs,
    setAgentChangesets: () => undefined,
    setDiffConfirmation: () => undefined,
    setActiveProjectKnowledgeGraph: () => undefined,
    setAgentMode: () => undefined,
    settleReviews: vi.fn(async () => []),
    applyPendingDiff: async () => undefined,
    refreshGitStatus: async () => undefined,
    request: request as never,
  });
  // eslint-disable-next-line react-hooks/globals -- test harness exposes hook results to assertions
  api = { store, run, show: setOnScreen };
  return null;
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


/** Each POST starts a run named after its conversation and stays open; every resume stream is recorded. */
const resumed: string[] = [];
const steered: string[] = [];
beforeEach(() => {
  resumed.length = 0;
  steered.length = 0;
  pageDiffs.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/code-space/agent') {
      const { sessionId } = JSON.parse(String(init!.body));
      return sse([
        { data: structured('run.created', {}, { runId: `run-${sessionId}`, sequence: 1 }) },
        { data: { type: 'diff_proposed', diffId: `d-${sessionId}`, filePath: 'a.ts', oldContent: '', newContent: 'x', unifiedDiff: '' } },
      ], { hang: true });
    }
    if (url.includes('/stream')) {
      resumed.push(url);
      return sse([], { hang: true });
    }
    if (url.includes('/steer')) steered.push(url);
    return new Response(JSON.stringify({ ok: true, runs: [] }), { status: 200 });
  }));
});

const add = (...ids: string[]) => act(() => ids.forEach((id) => api.store.updateSession({ ...createSession('p1'), id })));
const start = async (id: string) => {
  act(() => api.show(id));
  act(() => void api.run.handleRunAgent('go'));
  await flush();
  await flush();
};

describe('runs in several conversations', () => {
  it('leaves a second conversation free to start its own while the first works', async () => {
    add('s1', 's2');
    await start('s1');
    expect(api.run.agentRunning).toBe(true);
    act(() => api.show('s2'));
    // The fault: this was true, so a message here was sent to the run of s1.
    expect(api.run.agentRunning).toBe(false);
    expect(await api.run.handleSteer('hello')).toMatchObject({ ok: false });
    await start('s2');
    expect(api.run.runningSessionIds.sort()).toEqual(['s1', 's2']);
    expect(steered).toEqual([]);
  });

  it('stops only the conversation on screen', async () => {
    add('s1', 's2');
    await start('s1');
    await start('s2');
    await act(async () => void (await api.run.handleCancelRun()));
    await flush();
    expect(api.run.runningSessionIds).toEqual(['s1']);
    expect(api.store.sessionsRef.current.find((item) => item.id === 's1')?.status).not.toBe('cancelled');
  });

  it('has no limit, keeps connections free, and picks a run up again when its conversation is opened', async () => {
    const ids = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'];
    add(...ids);
    for (const id of ids) await start(id);
    await flush();
    expect(api.run.runningSessionIds.sort()).toEqual(ids);
    const open = vi.mocked(fetch).mock.calls.filter(([url, init]) => (url === '/api/code-space/agent' || String(url).includes('/stream')) && !init?.signal?.aborted);
    expect(open.length).toBeLessThanOrEqual(2);
    // Nothing was written into the conversations put aside: they are still working.
    expect(api.store.sessionsRef.current.every((item) => !item.messages.some((message) => message.content.startsWith('⚠')))).toBe(true);
    act(() => api.show('s1'));
    await flush();
    expect(resumed.some((url) => url.includes(encodeURIComponent('run-s1')))).toBe(true);
    expect(api.run.agentRunning).toBe(true);
  });
});
