'use client';

import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { changeConversationList, type ConversationState, type ListMarks } from '@/lib/code-space/client/conversationStates';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';

/** Set once this browser's own pins and archive have been given to the server, which keeps them from then on. */
const GIVEN = 'codoptic.list-marks-shared.v1';

/**
 * Pinned and archived are the same on this page and on a phone: the server's marks are taken over with every look at it, and a
 * change here is sent there. Returns how to change them.
 */
export function useSharedMarks({ sessions, sessionsRef, states, patchSession, lookAgain, onProblem }: {
  sessions: readonly CodeSpaceAgentSession[];
  sessionsRef: RefObject<CodeSpaceAgentSession[]>;
  states: readonly ConversationState[];
  patchSession: (sessionId: string, updater: (session: CodeSpaceAgentSession) => CodeSpaceAgentSession) => void;
  lookAgain: () => Promise<void>;
  onProblem: (message: string) => void;
}): (sessionId: string, marks: ListMarks) => Promise<void> {
  /** Sent and not answered yet: until then a look at the server may still show the old mark. */
  const sending = useRef(new Map<string, number>());
  const mark = useCallback(async (sessionId: string, { pinned, archived }: ListMarks) => {
    sending.current.set(sessionId, (sending.current.get(sessionId) ?? 0) + 1);
    try {
      await changeConversationList({ action: 'mark', sessionId, ...(pinned === undefined ? {} : { pinned }), ...(archived === undefined ? {} : { archived }) });
    } catch (error) {
      patchSession(sessionId, (session) => ({ ...session, ...(pinned === undefined ? {} : { pinned: !pinned }), ...(archived === undefined ? {} : { archived: !archived }) }));
      onProblem((error as Error).message);
    } finally {
      const left = (sending.current.get(sessionId) ?? 1) - 1;
      if (left) sending.current.set(sessionId, left);
      else sending.current.delete(sessionId);
    }
    await lookAgain();
  }, [lookAgain, onProblem, patchSession]);

  const loaded = sessions.length > 0;
  useEffect(() => {
    if (!loaded || !states.length) return;
    const first = !localStorage.getItem(GIVEN);
    localStorage.setItem(GIVEN, '1');
    const held = new Map((sessionsRef.current ?? []).map((session) => [session.id, session]));
    for (const state of states) {
      const session = held.get(state.sessionId);
      if (!session || sending.current.has(state.sessionId)) continue;
      const pinned = Boolean(state.pinned);
      const archived = Boolean(state.archived);
      if (Boolean(session.pinned) === pinned && session.archived === archived) continue;
      if (first && ((session.pinned && !pinned) || (session.archived && !archived))) void mark(session.id, { pinned: Boolean(session.pinned) || pinned, archived: session.archived || archived });
      else patchSession(session.id, (current) => ({ ...current, pinned, archived }));
    }
  }, [loaded, mark, patchSession, sessionsRef, states]);
  return mark;
}
