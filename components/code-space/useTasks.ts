'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TaskDetail, TaskRow } from '@/lib/code-space/runtime/taskBoard';
import { describeNetworkError } from '@/lib/code-space/client/networkError';

export interface Tasks {
  running: TaskRow[];
  finished: TaskRow[];
  error: string | null;
  refresh: () => Promise<void>;
  read: (id: string) => Promise<TaskDetail>;
  /** With no id, every task that can be stopped. */
  stop: (id?: string) => Promise<void>;
  message: (id: string, text: string) => Promise<string>;
}

const LOOK_AGAIN_MS = 3_000;
type Rows = { running: TaskRow[]; finished: TaskRow[] };
const NONE: Rows = { running: [], finished: [] };

/** What the open conversation has going in the background. It looks again while the agent or a task works, and once more after. */
export function useTasks(sessionId: string | undefined, runId: string | undefined, working: boolean): Tasks {
  const [rows, setRows] = useState<Rows>(NONE);
  const [error, setError] = useState<string | null>(null);
  const whose = new URLSearchParams({ ...(sessionId ? { sessionId } : {}), ...(runId ? { runId } : {}) }).toString();
  const current = useRef(whose);
  useEffect(() => {
    current.current = whose;
  }, [whose]);

  const get = useCallback(async <T,>(query: string): Promise<T> => {
    const response = await fetch(`/api/code-space/tasks?${query}`, { cache: 'no-store' });
    const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!response.ok || !body) throw new Error(body?.error ?? 'The tasks could not be read.');
    return body;
  }, []);
  const post = useCallback(async (body: object): Promise<{ text?: string }> => {
    const response = await fetch('/api/code-space/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, runId, ...body }) });
    const answer = (await response.json().catch(() => null)) as { text?: string; error?: string } | null;
    if (!response.ok) throw new Error(answer?.error ?? 'That did not work.');
    return answer ?? {};
  }, [sessionId, runId]);

  const refresh = useCallback(async () => {
    if (!sessionId) return setRows(NONE);
    try {
      const next = await get<Rows>(whose);
      // The answer for a conversation that is no longer open is dropped.
      if (current.current !== whose) return;
      setRows({ running: next.running ?? [], finished: next.finished ?? [] });
      setError(null);
    } catch (caught) {
      if (current.current === whose) setError(describeNetworkError(caught));
    }
  }, [get, sessionId, whose]);

  useEffect(() => {
    setRows(NONE);
    setError(null);
  }, [sessionId]);
  const busy = working || rows.running.length > 0;
  useEffect(() => {
    void refresh();
    if (!busy) return;
    const timer = setInterval(() => void refresh(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  return {
    ...rows,
    error,
    refresh,
    read: useCallback((id) => get<TaskDetail>(`${whose}&task=${encodeURIComponent(id)}`), [get, whose]),
    stop: useCallback(async (id) => {
      await post(id === undefined ? { action: 'stop-all' } : { action: 'stop', task: id }).catch((caught) => setError(describeNetworkError(caught)));
      await refresh();
    }, [post, refresh]),
    message: useCallback(async (id, text) => (await post({ action: 'message', task: id, text })).text ?? 'Sent.', [post]),
  };
}
