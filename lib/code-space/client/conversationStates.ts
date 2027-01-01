'use client';

import type { OutsideAgentId } from '@/lib/agents/outside/types';
import { useCallback, useEffect, useRef, useState } from 'react';

/** One conversation on this Mac as the server sees it. */
export interface ConversationState {
  sessionId: string;
  runId: string;
  projectRoot: string;
  /** Nothing is at projectRoot any more: moved, renamed or deleted. */
  folderGone?: boolean;
  projectName: string;
  title: string;
  request: string;
  mode: string;
  state: 'working' | 'waiting' | 'queued' | 'blocked' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'asleep';
  startedAt: number;
  updatedAt: number;
  needsLook?: boolean;
  /** Another agent on this Mac did its latest run. */
  agent?: OutsideAgentId;
  /** The conversation that started it with start_run. */
  startedBy?: string;
  /** Kept on top, or put away. The same on every page and phone. */
  pinned?: boolean;
  archived?: boolean;
}

const LOOK_MS = 8_000;

export type ListMarks = { pinned?: boolean; archived?: boolean };
export type ListChange = { action: 'remove'; sessionIds: string[] } | ({ action: 'mark'; sessionId: string } & ListMarks) | { action: 'rename' | 'name'; sessionId: string; title: string } | { action: 'place'; sessionId: string; root: string } | { action: 'move'; from: string; to: string };

/** Changes the list on the server, where a conversation this page never opened is known too. Throws in words for the person. */
export async function changeConversationList(change: ListChange): Promise<void> {
  const answer = await fetch('/api/code-space/conversations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }).catch(() => null);
  if (answer?.ok) return;
  const said = (await answer?.json().catch(() => null)) as { error?: string } | null | undefined;
  throw new Error(`The list of conversations could not be changed. ${said?.error ?? 'Codoptic is not answering. Try again.'}`);
}

/** Where every conversation stands, looked at again while the page is in view. An unanswered look keeps the last one. */
export function useConversationStates(): { states: ConversationState[]; lookAgain: () => Promise<void> } {
  const [states, setStates] = useState<ConversationState[]>([]);
  const looking = useRef<() => Promise<void>>(async () => undefined);
  const lookAgain = useCallback(() => looking.current(), []);
  useEffect(() => {
    let gone = false;
    let last = '';
    let asked = 0;
    const look = async () => {
      const mine = ++asked;
      const answer = await fetch('/api/code-space/runs/recent').catch(() => null);
      if (!answer?.ok) return;
      const text = await answer.text();
      // The list is drawn again only when something in it changed.
      // An answer to an earlier look may still hold what was just removed.
      if (gone || text === last || mine !== asked) return;
      last = text;
      setStates((JSON.parse(text) as { conversations: ConversationState[] }).conversations);
    };
    looking.current = look;
    const onVisible = () => { if (document.visibilityState !== 'hidden') void look(); };
    onVisible();
    const timer = setInterval(onVisible, LOOK_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return { states, lookAgain };
}
