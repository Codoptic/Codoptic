import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const saved: string[] = [];
const deleted: string[] = [];
vi.mock('@/lib/code-space/persistence', async () => {
  const actual = await vi.importActual<typeof import('@/lib/code-space/persistence')>('@/lib/code-space/persistence');
  return {
    ...actual,
    saveCodeSpaceSession: vi.fn(async (session: CodeSpaceAgentSession) => {
      saved.push(`${session.id}:${session.messages.length}`);
    }),
    deleteCodeSpaceSession: vi.fn(async (id: string) => {
      deleted.push(id);
    }),
    flushCodeSpaceSessionWrites: vi.fn(async () => undefined),
  };
});

import { useSessionStore, type SessionStore } from '../workspace/useSessionStore';
import { createSession } from '../workspace/helpers';

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let store!: SessionStore;

function Harness() {
  // eslint-disable-next-line react-hooks/globals -- test harness exposes the hook result to assertions
  store = useSessionStore();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  saved.length = 0;
  deleted.length = 0;
  container = document.createElement('div');
  root = createRoot(container);
  act(() => root!.render(<Harness />));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container = null;
  vi.useRealTimers();
});

describe('useSessionStore', () => {
  it('applies streaming patches synchronously but persists once after a quiet period', async () => {
    const session = createSession('p1');
    act(() => store.updateSession(session));
    expect(saved).toEqual([`${session.id}:0`]);

    act(() => {
      for (let i = 0; i < 20; i += 1) {
        store.appendSessionMessage(session.id, { id: `m${i}`, role: 'assistant', content: 'x', createdAt: i });
      }
    });
    // State is current immediately (no deferred-updater skipped saves) ...
    expect(store.sessionsRef.current[0]!.messages).toHaveLength(20);
    // ... but IndexedDB has not been written 20 times.
    expect(saved).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(saved).toEqual([`${session.id}:0`, `${session.id}:20`]);
  });

  it('does not write when a patch changes nothing', async () => {
    const session = createSession('p1');
    act(() => store.updateSession(session));
    saved.length = 0;
    act(() => store.patchSession(session.id, (current) => current));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(saved).toEqual([]);
  });

  it('removing a session cancels its pending write so it is not resurrected', async () => {
    const session = createSession('p1');
    act(() => store.updateSession(session));
    act(() => store.appendSessionMessage(session.id, { id: 'm', role: 'user', content: 'hi', createdAt: 1 }));
    saved.length = 0;
    await act(async () => {
      await store.removeSession(session.id);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(deleted).toEqual([session.id]);
    expect(saved).toEqual([]);
    expect(store.sessionsRef.current).toHaveLength(0);
  });

  it('flushes pending writes on pagehide', () => {
    const session = createSession('p1');
    act(() => store.updateSession(session));
    act(() => store.appendSessionMessage(session.id, { id: 'm', role: 'user', content: 'hi', createdAt: 1 }));
    saved.length = 0;
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(saved).toEqual([`${session.id}:1`]);
  });

  it('drops only the removed project sessions', () => {
    const a = createSession('p1');
    const b = createSession('p2');
    act(() => {
      store.updateSession(a);
      store.updateSession(b);
    });
    act(() => {
      store.removeSessionsForProject('p1');
    });
    expect(store.sessionsRef.current.map((s) => s.id)).toEqual([b.id]);
  });

  it('keeps a tool call’s app card, picture and undo when a later update only changes its status', () => {
    const session = createSession('p1');
    act(() => store.updateSession(session));
    const card = { uri: 'ui://codoptic-lab/chart', server: 'chart-lab', tool: 'show_chart', key: 'k1', htmlHash: 'h1', resultId: 'r1' };
    act(() => store.upsertSessionToolCall(session.id, { id: 'call-1', name: 'mcp__chart-lab__show_chart', status: 'running', summary: 'Running' }));
    act(() => store.upsertSessionToolCall(session.id, { id: 'call-1', name: 'mcp__chart-lab__show_chart', status: 'success', summary: 'Done', media: { card } }));
    act(() => store.upsertSessionToolCall(session.id, { id: 'call-1', name: 'mcp__chart-lab__show_chart', status: 'success', summary: 'Done again' }));
    const call = store.sessionsRef.current.find((s) => s.id === session.id)!.toolCalls.find((c) => c.id === 'call-1')!;
    expect(call.media?.card).toEqual(card);
  });
});
