'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CodeSpaceAgentSession, CodeSpaceProject } from '@/lib/code-space/core';
import type { CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';
import {
  acceptedHunkIdSet,
  applyAcceptedDiffHunks,
  everyHunkResolved,
  hasAcceptedHunks,
  resolvedContentForHunk,
  type CodeSpacePendingDiff,
} from '../diffHunks';
import { applyPatchRemote } from './patchApi';
import { fromSessionPendingDiff, toSessionPendingDiff } from './helpers';
import type { AgentChangeset, DiffConfirmationState } from './types';
import type { WorkspaceRequest } from './useRequestScope';

export interface UsePatchReviewParams {
  activeProject: CodeSpaceProject | null;
  activeSession: CodeSpaceAgentSession | null;
  executionPolicy: CodeSpaceExecutionPolicy;
  ensureSession: () => CodeSpaceAgentSession;
  patchSession: (sessionId: string, updater: (session: CodeSpaceAgentSession) => CodeSpaceAgentSession) => void;
  refreshGitStatus: (project: CodeSpaceProject) => Promise<void>;
  setError: (message: string | null) => void;
  request: WorkspaceRequest;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Pending-diff review state, the accept/reject handlers, and their persistence onto the session. */
export function usePatchReview(params: UsePatchReviewParams) {
  const { activeProject, activeSession, executionPolicy, ensureSession, patchSession, refreshGitStatus, setError, request } = params;
  const [pendingDiffs, setPendingDiffs] = useState<CodeSpacePendingDiff[]>([]);
  const [agentChangesets, setAgentChangesets] = useState<AgentChangeset[]>([]);
  const [diffConfirmation, setDiffConfirmation] = useState<DiffConfirmationState | null>(null);
  const applyingDiffIdsRef = useRef<Set<string>>(new Set());
  const panelRestoreSessionIdRef = useRef<string | null>(null);
  const skipPanelPersistRef = useRef(false);

  // Restore agent-panel UI state when switching sessions or hydrating from IndexedDB.
  useEffect(() => {
    if (!activeSession) {
      panelRestoreSessionIdRef.current = null;
      return;
    }
    if (panelRestoreSessionIdRef.current === activeSession.id) return;
    panelRestoreSessionIdRef.current = activeSession.id;
    skipPanelPersistRef.current = true;
    setPendingDiffs((activeSession.pendingPanelDiffs ?? []).map(fromSessionPendingDiff));
    setAgentChangesets(activeSession.agentChangesets ?? []);
    setDiffConfirmation(activeSession.diffConfirmation ?? null);
    queueMicrotask(() => {
      skipPanelPersistRef.current = false;
    });
  }, [activeSession]);

  // Keyed on the session id, not the session object: the object changes on every streamed patch and
  // re-serialising the diff queue each time is wasted work (the updater receives the live session).
  const activeSessionId = activeSession?.id ?? null;
  useEffect(() => {
    if (skipPanelPersistRef.current || !activeSessionId) return;
    patchSession(activeSessionId, (session) => {
      const nextDiffs = pendingDiffs.map(toSessionPendingDiff);
      const sameDiffs = JSON.stringify(session.pendingPanelDiffs ?? []) === JSON.stringify(nextDiffs);
      if (sameDiffs) return session;
      return { ...session, pendingPanelDiffs: nextDiffs, updatedAt: Date.now() };
    });
  }, [activeSessionId, patchSession, pendingDiffs]);

  useEffect(() => {
    if (skipPanelPersistRef.current || !activeSessionId) return;
    patchSession(activeSessionId, (session) => {
      const nextConfirmation = diffConfirmation ?? undefined;
      if (JSON.stringify(session.diffConfirmation ?? null) === JSON.stringify(nextConfirmation ?? null)) return session;
      return { ...session, diffConfirmation: nextConfirmation, updatedAt: Date.now() };
    });
  }, [activeSessionId, diffConfirmation, patchSession]);

  // Root Cause vs Logic: auto mode only changed how diffs were labeled; the workspace still held them in a manual review queue. Reuse the existing apply path so auto mode can commit the patch immediately and manual mode can keep the same confirmation flow.
  const finalizePendingDiff = useCallback(
    (diff: CodeSpacePendingDiff) => {
      const session = activeSession ?? ensureSession();
      const acceptedAt = Date.now();
      const afterContent = diff.deleted ? '' : applyAcceptedDiffHunks(diff.oldContent, diff.hunks, acceptedHunkIdSet(diff.hunkStatus));
      if (hasAcceptedHunks(diff.hunkStatus)) {
        const entry: AgentChangeset = {
          filePath: diff.filePath,
          beforeContent: diff.oldContent,
          afterContent,
          deleted: diff.deleted && afterContent === '',
          acceptedAt,
        };
        setAgentChangesets((current) => [...current.filter((item) => item.filePath !== diff.filePath), entry]);
        patchSession(session.id, (current) => ({
          ...current,
          filesChanged: Array.from(new Set([...current.filesChanged, diff.filePath])),
          agentChangesets: [...current.agentChangesets.filter((item) => item.filePath !== diff.filePath), entry],
          updatedAt: Date.now(),
        }));
      }
      setPendingDiffs((current) => current.filter((item) => item.diffId !== diff.diffId));
      if (activeProject) void refreshGitStatus(activeProject);
    },
    [activeProject, activeSession, ensureSession, patchSession, refreshGitStatus],
  );

  const applyPendingDiff = useCallback(
    async (diff: CodeSpacePendingDiff, options?: { removeOnFailure?: boolean }) => {
      if (applyingDiffIdsRef.current.has(diff.diffId) || !activeProject?.rootPath) return;
      applyingDiffIdsRef.current.add(diff.diffId);
      const session = activeSession ?? ensureSession();
      try {
        await applyPatchRemote(request, {
          rootPath: activeProject.rootPath,
          projectId: activeProject.id,
          runId: session.id,
          patchId: diff.diffId,
          file: { path: diff.filePath, beforeContent: diff.oldContent, afterContent: diff.newContent, deleted: diff.deleted },
        });
        finalizePendingDiff({
          ...diff,
          hunkStatus: Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, 'accepted' as const])),
        });
      } catch (error) {
        setError(errorText(error));
        if (options?.removeOnFailure) {
          setPendingDiffs((current) => current.filter((item) => item.diffId !== diff.diffId));
        }
      } finally {
        applyingDiffIdsRef.current.delete(diff.diffId);
      }
    },
    [activeProject, activeSession, ensureSession, finalizePendingDiff, request, setError],
  );

  const updatePendingDiff = useCallback((diffId: string, updater: (current: CodeSpacePendingDiff) => CodeSpacePendingDiff) => {
    setPendingDiffs((current) => current.map((item) => (item.diffId === diffId ? updater(item) : item)));
  }, []);

  const acceptPendingHunk = useCallback(
    async (diffId: string, hunkId: string, afterContentOverride?: string) => {
      const diff = pendingDiffs.find((item) => item.diffId === diffId);
      if (!diff || !activeProject?.rootPath) return;
      const hunk = diff.hunks.find((item) => item.id === hunkId);
      if (!hunk || diff.hunkStatus[hunkId]) return;

      updatePendingDiff(diffId, (current) => ({ ...current, applyingHunkId: hunkId, error: undefined }));
      const beforeContent = resolvedContentForHunk(diff);
      const afterContent = afterContentOverride ?? resolvedContentForHunk(diff, hunkId);

      try {
        const session = activeSession ?? ensureSession();
        await applyPatchRemote(request, {
          rootPath: activeProject.rootPath,
          projectId: activeProject.id,
          runId: session.id,
          patchId: `${diff.diffId}:${hunkId}`,
          file: { path: diff.filePath, beforeContent, afterContent, deleted: diff.deleted && afterContent === '' },
        });
        const updatedDiff: CodeSpacePendingDiff = {
          ...diff,
          applyingHunkId: undefined,
          hunkStatus: { ...diff.hunkStatus, [hunkId]: 'accepted' as const },
          error: undefined,
        };
        updatePendingDiff(diffId, () => updatedDiff);
        if (everyHunkResolved(updatedDiff.hunks, updatedDiff.hunkStatus)) {
          finalizePendingDiff(updatedDiff);
        } else {
          void refreshGitStatus(activeProject);
        }
      } catch (error) {
        updatePendingDiff(diffId, (current) => ({ ...current, applyingHunkId: undefined, error: errorText(error) }));
      }
    },
    [activeProject, activeSession, ensureSession, finalizePendingDiff, pendingDiffs, refreshGitStatus, request, updatePendingDiff],
  );

  const rejectPendingHunk = useCallback(
    (diffId: string, hunkId: string) => {
      const diff = pendingDiffs.find((item) => item.diffId === diffId);
      if (!diff) return;
      const updatedDiff: CodeSpacePendingDiff = {
        ...diff,
        hunkStatus: { ...diff.hunkStatus, [hunkId]: 'rejected' as const },
        error: undefined,
      };
      updatePendingDiff(diffId, () => updatedDiff);
      if (everyHunkResolved(updatedDiff.hunks, updatedDiff.hunkStatus)) finalizePendingDiff(updatedDiff);
    },
    [finalizePendingDiff, pendingDiffs, updatePendingDiff],
  );

  const acceptAllPendingHunks = useCallback(
    async (diffId: string) => {
      const diff = pendingDiffs.find((item) => item.diffId === diffId);
      if (!diff || !activeProject?.rootPath) return;
      updatePendingDiff(diffId, (current) => ({ ...current, applyingAll: true, error: undefined }));
      try {
        const session = activeSession ?? ensureSession();
        await applyPatchRemote(request, {
          rootPath: activeProject.rootPath,
          projectId: activeProject.id,
          runId: session.id,
          patchId: `${diff.diffId}:all`,
          file: {
            path: diff.filePath,
            beforeContent: resolvedContentForHunk(diff),
            afterContent: diff.deleted ? '' : diff.newContent,
            deleted: diff.deleted,
          },
        });
        finalizePendingDiff({
          ...diff,
          hunkStatus: Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, 'accepted' as const])),
        });
      } catch (error) {
        updatePendingDiff(diffId, (current) => ({ ...current, applyingAll: false, error: errorText(error) }));
      }
    },
    [activeProject, activeSession, ensureSession, finalizePendingDiff, pendingDiffs, request, updatePendingDiff],
  );

  const rejectAllPendingHunks = useCallback(
    (diffId: string) => {
      const diff = pendingDiffs.find((item) => item.diffId === diffId);
      if (!diff) return;
      finalizePendingDiff({
        ...diff,
        hunkStatus: Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, 'rejected' as const])),
      });
    },
    [finalizePendingDiff, pendingDiffs],
  );

  /**
   * Before "Keep and check": finishes a file the person decided on part by part (what they turned down stays out), and says
   * which files are settled, so the server writes only the ones still waiting.
   */
  const settleReviews = useCallback(
    async (paths: readonly string[]): Promise<string[]> => {
      for (const diff of pendingDiffs) {
        if (!paths.includes(diff.filePath) || Object.keys(diff.hunkStatus).length === 0 || !activeProject?.rootPath) continue;
        const hunkStatus = Object.fromEntries(diff.hunks.map((hunk) => [hunk.id, diff.hunkStatus[hunk.id] ?? ('accepted' as const)]));
        const beforeContent = resolvedContentForHunk(diff);
        const afterContent = applyAcceptedDiffHunks(diff.oldContent, diff.hunks, acceptedHunkIdSet(hunkStatus));
        if (afterContent !== beforeContent) {
          await applyPatchRemote(request, {
            rootPath: activeProject.rootPath,
            projectId: activeProject.id,
            runId: (activeSession ?? ensureSession()).id,
            patchId: `${diff.diffId}:rest`,
            file: { path: diff.filePath, beforeContent, afterContent, deleted: false },
          });
        }
        finalizePendingDiff({ ...diff, hunkStatus });
      }
      const waiting = new Set(pendingDiffs.filter((diff) => Object.keys(diff.hunkStatus).length === 0).map((diff) => diff.filePath));
      return paths.filter((path) => !waiting.has(path));
    },
    [activeProject, activeSession, ensureSession, finalizePendingDiff, pendingDiffs, request],
  );

  // Auto mode applies queued diffs as soon as they arrive.
  useEffect(() => {
    if (executionPolicy !== 'auto' || pendingDiffs.length === 0) return;
    for (const diff of pendingDiffs) {
      void applyPendingDiff(diff, { removeOnFailure: true });
    }
  }, [applyPendingDiff, executionPolicy, pendingDiffs]);

  return {
    pendingDiffs,
    setPendingDiffs,
    agentChangesets,
    setAgentChangesets,
    diffConfirmation,
    setDiffConfirmation,
    applyPendingDiff,
    acceptPendingHunk,
    rejectPendingHunk,
    acceptAllPendingHunks,
    rejectAllPendingHunks,
    settleReviews,
  };
}
