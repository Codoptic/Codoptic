import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationState } from '@/lib/code-space/client/conversationStates';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import { createSession } from '../workspace/helpers';
import { useSharedMarks } from '../workspace/useSharedMarks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const state = (sessionId: string, change: Partial<ConversationState> = {}): ConversationState => ({ sessionId, runId: 'r', projectRoot: '/a', projectName: 'a', title: 't', request: 'r', mode: 'code', state: 'done', startedAt: 1, updatedAt: 1, ...change });

let root: Root;
let host: HTMLDivElement;
let ref: { current: CodeSpaceAgentSession[] };
let mark: ReturnType<typeof useSharedMarks>;
let bodies: unknown[];
let ok: boolean;
const problem = vi.fn();
const patch = (id: string, updater: (session: CodeSpaceAgentSession) => CodeSpaceAgentSession) => { ref.current = ref.current.map((session) => (session.id === id ? updater(session) : session)); };
const again = async () => undefined;
function Page({ states }: { states: ConversationState[] }) {
  const latest = useSharedMarks({ sessions: ref.current, sessionsRef: ref, states, patchSession: patch, lookAgain: again, onProblem: problem });
  useLayoutEffect(() => { mark = latest; });
  return null;
}
const show = (states: ConversationState[]) => act(async () => root.render(<Page states={states} />));
const held = (change: Partial<CodeSpaceAgentSession> = {}) => { ref = { current: [{ ...createSession('a', 's'), id: 's', ...change }] }; };
beforeEach(() => {
  localStorage.clear();
  bodies = [];
  ok = true;
  problem.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return Response.json(ok ? { ok } : { error: 'No.' }, { status: ok ? 200 : 500 }); }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('pins and archive shared with the phone', () => {
  it('gives the server the pins this browser had, once, and takes over the server’s from then on', async () => {
    held({ pinned: true });
    await show([state('s')]);
    expect(bodies).toEqual([{ action: 'mark', sessionId: 's', pinned: true, archived: false }]);
    expect(ref.current[0]!.pinned).toBe(true);
    await show([state('s', { pinned: false })]);
    expect(ref.current[0]!.pinned).toBe(false);
    expect(bodies).toHaveLength(1);
  });

  it('shows what was pinned or archived on the phone', async () => {
    held();
    await show([state('s', { pinned: true })]);
    expect(ref.current[0]!.pinned).toBe(true);
    await show([state('s', { archived: true })]);
    expect(ref.current[0]).toMatchObject({ pinned: false, archived: true });
  });

  it('takes a change back when the server refuses it', async () => {
    held({ pinned: true });
    ok = false;
    await show([]);
    await act(async () => mark('s', { pinned: true }));
    expect(ref.current[0]!.pinned).toBe(false);
    expect(problem).toHaveBeenCalledWith(expect.stringContaining('No.'));
  });
});
