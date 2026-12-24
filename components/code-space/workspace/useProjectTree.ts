'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { isAbortError } from '@/lib/code-space/client/fetchWithTimeout';
import type { CodeSpaceEditorTab, CodeSpaceProject, CodeSpaceTreeNode } from '@/lib/code-space/core';
import { deleteCodeSpaceProject, deleteCodeSpaceTab } from '@/lib/code-space/persistence';
import type { TreeResponse } from './types';
import type { WorkspaceProjectRequest, WorkspaceRequest } from './useRequestScope';

export interface UseProjectTreeParams {
  projects: CodeSpaceProject[];
  projectsRef: MutableRefObject<CodeSpaceProject[]>;
  tabsRef: MutableRefObject<CodeSpaceEditorTab[]>;
  activeProjectId: string | null;
  revealHidden: boolean;
  setProjects: Dispatch<SetStateAction<CodeSpaceProject[]>>;
  setTabs: Dispatch<SetStateAction<CodeSpaceEditorTab[]>>;
  setActiveTabId: Dispatch<SetStateAction<string | null>>;
  setActiveProjectId: Dispatch<SetStateAction<string | null>>;
  setActiveSessionId: Dispatch<SetStateAction<string | null>>;
  setLocalPath: (value: string) => void;
  removeSessionsForProject: (projectId: string) => Array<{ id: string }>;
  refreshGitStatus: (project: CodeSpaceProject) => Promise<void>;
  request: WorkspaceRequest;
  requestInProject: WorkspaceProjectRequest;
  setError: (message: string | null) => void;
}

/** Explorer tree state plus the empty-project sweep and project removal bookkeeping. */
export function useProjectTree(params: UseProjectTreeParams) {
  const {
    projects,
    projectsRef,
    tabsRef,
    activeProjectId,
    revealHidden,
    setProjects,
    setTabs,
    setActiveTabId,
    setActiveProjectId,
    setActiveSessionId,
    setLocalPath,
    removeSessionsForProject,
    refreshGitStatus,
    request,
    requestInProject,
    setError,
  } = params;
  const [treeChildren, setTreeChildren] = useState<Record<string, CodeSpaceTreeNode[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loadingTree, setLoadingTree] = useState<Record<string, boolean>>({});
  const autoDeletingProjectIds = useRef<Set<string>>(new Set());
  // Root Cause vs Logic: Hidden-only roots (e.g. `.git`) look empty in the explorer; only run the empty-folder check once per project so we do not re-trigger loadTree in a loop.
  const emptyAutoDeleteCheckedIds = useRef<Set<string>>(new Set());

  const reportError = useCallback(
    (err: unknown) => {
      if (isAbortError(err)) return;
      setError(err instanceof Error ? err.message : String(err));
    },
    [setError],
  );

  const finalizeProjectRemoval = useCallback(
    (projectId: string) => {
      emptyAutoDeleteCheckedIds.current.delete(projectId);
      let remainingProjects: CodeSpaceProject[] = [];
      setProjects((current) => {
        remainingProjects = current.filter((item) => item.id !== projectId);
        return remainingProjects;
      });
      const remainingSessions = removeSessionsForProject(projectId);
      setActiveSessionId((activeId) => {
        if (activeId && !remainingSessions.some((session) => session.id === activeId)) {
          return remainingSessions[0]?.id ?? null;
        }
        return activeId;
      });
      // Root Cause vs Logic: dropping a project left its tabs in IndexedDB, so they reappeared after reload; delete the persisted rows when the project is gone.
      const removedTabs = tabsRef.current.filter((tab) => tab.projectId === projectId);
      const removedTabIds = new Set(removedTabs.map((tab) => tab.id));
      setTabs((current) => current.filter((tab) => tab.projectId !== projectId));
      setActiveTabId((activeId) => (activeId && removedTabIds.has(activeId) ? null : activeId));
      for (const tab of removedTabs) void deleteCodeSpaceTab(tab.id);
      setActiveProjectId((activeId) => {
        if (activeId !== projectId) return activeId;
        setLocalPath('');
        return remainingProjects[0]?.id ?? null;
      });
    },
    [removeSessionsForProject, setActiveProjectId, setActiveSessionId, setActiveTabId, setLocalPath, setProjects, setTabs, tabsRef],
  );

  // Root Cause vs Logic: `loadTree` depends on this helper via its dependency array, so declare it before `loadTree` to avoid the temporal dead zone that caused the ReferenceError.
  // Motivation vs Logic: A sidebar entry that resolves to an empty directory (or to a path that no
  // longer exists on disk) is dead weight—e.g. a half-finished `git clone` that produced just a
  // bare folder. We confirm the directory is genuinely empty by listing it with revealHidden=true
  // and only then drop it from the sidebar and IndexedDB. We intentionally do NOT remove the
  // directory on disk: the user explicitly added that path and may want to populate it later.
  const verifyAndDeleteEmptyProject = useCallback(
    async (project: CodeSpaceProject) => {
      if (!project.rootPath) return;
      if (autoDeletingProjectIds.current.has(project.id)) return;
      autoDeletingProjectIds.current.add(project.id);
      try {
        const query = new URLSearchParams({ rootPath: project.rootPath, path: '', revealHidden: 'true' });
        // App-scoped: the background sweep checks non-active projects, which a project switch must not cancel.
        const res = await request(`/api/code-space/files?${query.toString()}`);
        const data = await res.json();
        const missingOnDisk = !res.ok && /ENOENT|no such file|not found/i.test(data.error ?? '');
        if (!res.ok && !missingOnDisk) {
          throw new Error(data.error ?? 'Unable to verify folder contents');
        }
        const hasEntries = res.ok && Array.isArray(data.entries) && data.entries.length > 0;
        if (hasEntries) return;
        finalizeProjectRemoval(project.id);
        await deleteCodeSpaceProject(project.id);
      } catch (err) {
        reportError(err);
      } finally {
        autoDeletingProjectIds.current.delete(project.id);
      }
    },
    [finalizeProjectRemoval, reportError, request],
  );

  const loadTree = useCallback(
    async (project: CodeSpaceProject, folderPath = '') => {
      if (!project.rootPath) return;
      if (autoDeletingProjectIds.current.has(project.id)) return;
      const key = `${project.id}:${folderPath}`;
      setLoadingTree((current) => ({ ...current, [key]: true }));
      setError(null);
      try {
        const query = new URLSearchParams({
          rootPath: project.rootPath,
          path: folderPath,
          revealHidden: revealHidden ? 'true' : 'false',
        });
        const res = await requestInProject(project.id, `/api/code-space/files?${query.toString()}`);
        const data = (await res.json()) as TreeResponse & { error?: string };
        if (!res.ok) throw new Error(data.error ?? 'Could not load folder');
        setTreeChildren((current) => ({ ...current, [key]: data.entries ?? [] }));
        if (!folderPath && (!data.entries || data.entries.length === 0) && !emptyAutoDeleteCheckedIds.current.has(project.id)) {
          emptyAutoDeleteCheckedIds.current.add(project.id);
          void verifyAndDeleteEmptyProject(project);
        }
      } catch (err) {
        reportError(err);
      } finally {
        setLoadingTree((current) => ({ ...current, [key]: false }));
      }
    },
    [reportError, requestInProject, revealHidden, setError, verifyAndDeleteEmptyProject],
  );

  const loadTreeRef = useRef(loadTree);
  const refreshGitStatusRef = useRef(refreshGitStatus);
  const verifyAndDeleteEmptyProjectRef = useRef(verifyAndDeleteEmptyProject);
  useLayoutEffect(() => {
    loadTreeRef.current = loadTree;
    refreshGitStatusRef.current = refreshGitStatus;
    verifyAndDeleteEmptyProjectRef.current = verifyAndDeleteEmptyProject;
  });

  // Root Cause vs Logic: Depending on `loadTree` in this effect re-ran whenever project state changed, causing a refresh loop; only react to active project / reveal-hidden changes.
  // The saved selection is read before the stored project list arrives, so the folder to list is not known yet; without
  // this the tree stayed empty after a reload.
  const activeRoot = projects.find((item) => item.id === activeProjectId)?.rootPath;
  useEffect(() => {
    const project = projectsRef.current.find((item) => item.id === activeProjectId);
    if (!project) return;
    void loadTreeRef.current(project, '');
    void refreshGitStatusRef.current(project);
  }, [activeProjectId, activeRoot, projectsRef, revealHidden]);

  // Motivation vs Logic: `loadTree` only sweeps the active project, so a non-active dead row (for
  // example, a half-finished `git clone` that produced an empty folder named "triage") would sit
  // in the sidebar until the user clicked it. Whenever the project list changes, check any
  // projects we have not yet verified once in the background so empty entries fall off on their
  // own. `emptyAutoDeleteCheckedIds` prevents duplicate checks per project per session.
  useEffect(() => {
    if (!projects.length) return;
    const pending = projects.filter(
      (project) =>
        project.rootPath &&
        !emptyAutoDeleteCheckedIds.current.has(project.id) &&
        !autoDeletingProjectIds.current.has(project.id),
    );
    if (!pending.length) return;
    for (const project of pending) {
      emptyAutoDeleteCheckedIds.current.add(project.id);
      void verifyAndDeleteEmptyProjectRef.current(project);
    }
  }, [projects]);

  return { treeChildren, expanded, setExpanded, loadingTree, loadTree, finalizeProjectRemoval, reportError };
}
