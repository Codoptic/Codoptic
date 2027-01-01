'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CodeSpaceAgentSession, CodeSpaceMessage } from '@/lib/code-space/core';
import {
  deleteCodeSpaceSession,
  flushCodeSpaceSessionWrites,
  mergeCodeSpaceSessions,
  saveCodeSpaceSession,
} from '@/lib/code-space/persistence';
import { createDebouncedWriter } from '@/lib/code-space/client/debouncedWriter';

type ToolCall = CodeSpaceAgentSession['toolCalls'][number];
type NewMessage = { id: string; role: CodeSpaceMessage['role']; content: string; createdAt: number };

/**
 * Session list state. The list lives in a ref as well as React state so a patch always sees the
 * latest session synchronously (the old functional-setState version could skip the save when React
 * deferred the updater). Streaming patches are persisted through a debounce: IndexedDB gets the
 * newest snapshot after a quiet period, not a whole-session write per event.
 */
export function useSessionStore() {
  const [sessions, setSessionsState] = useState<CodeSpaceAgentSession[]>([]);
  const sessionsRef = useRef<CodeSpaceAgentSession[]>([]);
  /** True once persisted sessions were merged in (the signal for page-load work such as run reattach). */
  const [hydrated, setHydrated] = useState(false);
  const [writer] = useState(() =>
    createDebouncedWriter<CodeSpaceAgentSession>({
      write: (_key, session) => saveCodeSpaceSession(session),
      delayMs: 400,
      maxWaitMs: 2000,
    }),
  );

  const commit = useCallback((next: CodeSpaceAgentSession[]) => {
    sessionsRef.current = next;
    setSessionsState(next);
  }, []);

  const flushWrites = useCallback(async () => {
    await writer.flush();
    await flushCodeSpaceSessionWrites();
  }, [writer]);

  useEffect(() => {
    const flush = () => void flushWrites();
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, [flushWrites]);

  /** Replace/insert a whole session at the front and persist it now (explicit user actions). */
  const updateSession = useCallback(
    (session: CodeSpaceAgentSession) => {
      commit([session, ...sessionsRef.current.filter((item) => item.id !== session.id)]);
      writer.cancel(session.id);
      void saveCodeSpaceSession(session);
    },
    [commit, writer],
  );

  // Motivation vs Logic: session updates stay scoped to one persisted record so independent
  // sessions can diverge without sharing history or tool state.
  const patchSession = useCallback(
    (sessionId: string, updater: (session: CodeSpaceAgentSession) => CodeSpaceAgentSession) => {
      const current = sessionsRef.current;
      const existing = current.find((session) => session.id === sessionId);
      if (!existing) return;
      const next = updater(existing);
      if (next === existing) return;
      commit([next, ...current.filter((session) => session.id !== sessionId)]);
      writer.schedule(sessionId, next);
    },
    [commit, writer],
  );

  const appendSessionMessage = useCallback(
    (sessionId: string, message: NewMessage) => {
      patchSession(sessionId, (session) => ({ ...session, messages: [...session.messages, message], updatedAt: Date.now() }));
    },
    [patchSession],
  );

  const updateSessionMessage = useCallback(
    (sessionId: string, messageId: string, updater: (message: CodeSpaceMessage) => CodeSpaceMessage) => {
      patchSession(sessionId, (session) => ({
        ...session,
        messages: session.messages.map((message) => (message.id === messageId ? updater(message) : message)),
        updatedAt: Date.now(),
      }));
    },
    [patchSession],
  );

  const upsertSessionToolCall = useCallback(
    (sessionId: string, toolCall: Partial<ToolCall> & { id: string; name: string }) => {
      patchSession(sessionId, (session) => {
        const existingIndex = session.toolCalls.findIndex((entry) => entry.id === toolCall.id);
        const existing = existingIndex >= 0 ? session.toolCalls[existingIndex] : null;
        const merged: ToolCall = {
          id: toolCall.id,
          name: toolCall.name,
          status: toolCall.status ?? existing?.status ?? 'running',
          summary: toolCall.summary ?? existing?.summary ?? '',
          input: toolCall.input ?? existing?.input,
          output: toolCall.output ?? existing?.output,
          error: toolCall.error ?? existing?.error,
          durationMs: toolCall.durationMs ?? existing?.durationMs,
          // What a tool returned for the person to see or undo: kept across later updates, or the card never shows.
          media: toolCall.media ?? existing?.media,
          undo: toolCall.undo ?? existing?.undo,
          saved: toolCall.saved ?? existing?.saved,
          jobId: toolCall.jobId ?? existing?.jobId,
          createdAt: toolCall.createdAt ?? existing?.createdAt ?? Date.now(),
          updatedAt: toolCall.updatedAt ?? Date.now(),
        };
        const nextToolCalls = [...session.toolCalls];
        if (existingIndex >= 0) nextToolCalls[existingIndex] = merged;
        else nextToolCalls.push(merged);
        return { ...session, toolCalls: nextToolCalls, updatedAt: Date.now() };
      });
    },
    [patchSession],
  );

  /** Drop a session from state and storage; cancels any queued write so it cannot reappear. */
  const removeSession = useCallback(
    async (sessionId: string): Promise<CodeSpaceAgentSession[]> => {
      writer.cancel(sessionId);
      const next = sessionsRef.current.filter((item) => item.id !== sessionId);
      commit(next);
      try {
        await deleteCodeSpaceSession(sessionId);
      } catch {
        // Persistence errors are non-critical; the UI already dropped the session.
      }
      return next;
    },
    [commit, writer],
  );

  const removeSessionsForProject = useCallback(
    (projectId: string): CodeSpaceAgentSession[] => {
      for (const session of sessionsRef.current) {
        if (session.projectId === projectId) writer.cancel(session.id);
      }
      const next = sessionsRef.current.filter((session) => session.projectId !== projectId);
      commit(next);
      return next;
    },
    [commit, writer],
  );

  const hydrate = useCallback(
    (stored: CodeSpaceAgentSession[]) => {
      commit(mergeCodeSpaceSessions(sessionsRef.current, stored));
      setHydrated(true);
    },
    [commit],
  );

  return {
    sessions,
    hydrated,
    sessionsRef,
    updateSession,
    patchSession,
    appendSessionMessage,
    updateSessionMessage,
    upsertSessionToolCall,
    removeSession,
    removeSessionsForProject,
    hydrate,
    flushWrites,
  };
}

export type SessionStore = ReturnType<typeof useSessionStore>;
