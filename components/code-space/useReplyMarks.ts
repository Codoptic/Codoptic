'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CodeSpaceMessage, ReplyFeedback } from '@/lib/code-space/core';
import { replyRunOf } from '@/lib/code-space/replyMarks';

export interface ReplyMarks {
  /** True when the reply is its run's last reply, so its mark is kept on the run and not in this browser. */
  serverMarked(messageId: string): boolean;
  /** The mark the run holds on that reply, or undefined for none. */
  markOf(messageId: string): ReplyFeedback | undefined;
  /** Saves a Good, Bad or cleared mark on the run. False when it could not be saved. */
  rate(messageId: string, feedback: ReplyFeedback | null): Promise<boolean>;
}

const markBody = (feedback: ReplyFeedback | null) => (feedback
  ? { rating: feedback.rating, ...(feedback.rating === 'bad' && feedback.reason ? { reason: feedback.reason } : {}) }
  : { rating: 'clear' });

/**
 * Marks on a run's last reply live in the run's events, the same place the phone reads them. A mark saved only in this browser
 * before that is moved to the run once, then dropped here. Other replies keep their browser mark.
 */
export function useReplyMarks(messages: CodeSpaceMessage[], clearLocal: (messageId: string) => void): ReplyMarks {
  const [marks, setMarks] = useState<Record<string, ReplyFeedback | null>>({});
  const messagesRef = useRef(messages);
  const clearRef = useRef(clearLocal);
  // The messages change on every streamed word: each run's mark is read once.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    messagesRef.current = messages;
    clearRef.current = clearLocal;
  });

  const replies = useMemo(() => {
    const finals = new Map<string, string>();
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      const reply = replyRunOf(messages, message.id);
      if (reply?.final) finals.set(message.id, reply.runId);
    }
    return finals;
  }, [messages]);

  useEffect(() => {
    for (const [messageId, runId] of replies) {
      const key = `${messageId}:${runId}`;
      if (asked.current.has(key)) continue;
      asked.current.add(key);
      void loadMark(messageId, runId);
    }

    async function loadMark(messageId: string, runId: string) {
      const url = `/api/code-space/runs/${encodeURIComponent(runId)}/feedback`;
      const response = await fetch(url).catch(() => null);
      if (!response?.ok) return;
      let feedback = ((await response.json().catch(() => ({}))) as { feedback?: ReplyFeedback | null }).feedback ?? null;
      const local = messagesRef.current.find((message) => message.id === messageId)?.metadata?.feedback;
      if (!feedback && local) {
        const saved = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(markBody(local)) }).catch(() => null);
        if (saved?.ok) {
          feedback = ((await saved.json().catch(() => ({}))) as { feedback?: ReplyFeedback | null }).feedback ?? local;
          clearRef.current(messageId);
        }
      }
      setMarks((current) => ({ ...current, [messageId]: feedback }));
    }
  }, [replies]);

  return {
    serverMarked: (messageId) => replies.has(messageId),
    markOf: (messageId) => marks[messageId] ?? undefined,
    rate: async (messageId, feedback) => {
      const runId = replies.get(messageId);
      if (!runId) return false;
      const response = await fetch(`/api/code-space/runs/${encodeURIComponent(runId)}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(markBody(feedback)) }).catch(() => null);
      if (!response?.ok) return false;
      const saved = ((await response.json().catch(() => ({}))) as { feedback?: ReplyFeedback | null }).feedback ?? null;
      setMarks((current) => ({ ...current, [messageId]: saved }));
      return true;
    },
  };
}
