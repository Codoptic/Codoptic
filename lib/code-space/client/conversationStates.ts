'use client';

import { useEffect, useState } from 'react';

/** One conversation on this Mac as the server sees it. */
export interface ConversationState {
  sessionId: string;
  runId: string;
  projectRoot: string;
  projectName: string;
  title: string;
  request: string;
  mode: string;
  state: 'working' | 'waiting' | 'queued' | 'blocked' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'asleep';
  startedAt: number;
  updatedAt: number;
  needsLook?: boolean;
  /** The conversation that started it with start_run. */
  startedBy?: string;
}

const LOOK_MS = 8_000;

/** Where every conversation stands, looked at again while the page is in view. An unanswered look keeps the last one. */
export function useConversationStates(): ConversationState[] {
  const [states, setStates] = useState<ConversationState[]>([]);
  useEffect(() => {
    let gone = false;
    let last = '';
    const look = async () => {
      if (document.visibilityState === 'hidden') return;
      const answer = await fetch('/api/code-space/runs/recent').catch(() => null);
      if (!answer?.ok) return;
      const text = await answer.text();
      // The list is drawn again only when something in it changed.
      if (gone || text === last) return;
      last = text;
      setStates((JSON.parse(text) as { conversations: ConversationState[] }).conversations);
    };
    void look();
    const timer = setInterval(() => void look(), LOOK_MS);
    const onVisible = () => void look();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return states;
}
