'use client';

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import {
  createCodeSpaceProject,
  dedupeCodeSpaceProjects,
  getCodeSpaceProjectDedupKey,
  type CodeSpaceAgentSession,
  type CodeSpaceProject,
} from '@/lib/code-space/core';
import { deleteCodeSpaceProject, saveCodeSpaceProject } from '@/lib/code-space/persistence';
import { changeConversationList } from '@/lib/code-space/client/conversationStates';
import type { useAppDialogs } from '@/components/shared/useAppDialogs';

type UseAppDialogs = ReturnType<typeof useAppDialogs>;
import { basename, createSession, joinPathSegments, nowId, parentPath, projectNameFromPath } from './helpers';
import type { WorkspaceRequest } from './useRequestScope';

type PromptDialog = UseAppDialogs['prompt'];

export interface UseProjectActionsParams {
  activeProject: CodeSpaceProject | null;
  activeProjectId: string | null;
  localPath: string;
  setLocalPath: (value: string) => void;
  setProjects: Dispatch<SetStateAction<CodeSpaceProject[]>>;
  setActiveProjectId: Dispatch<SetStateAction<string | null>>;
  setActiveSessionId: (id: string) => void;
  updateSession: (session: CodeSpaceAgentSession) => void;
  loadTree: (project: CodeSpaceProject, folderPath?: string) => Promise<void>;
  refreshGitStatus: (project: CodeSpaceProject) => Promise<void>;
  finalizeProjectRemoval: (projectId: string) => void;
  /** Takes the project's conversations off the server's list, or they would come back under a project that is gone. */
  removeConversationsOf: (project: CodeSpaceProject) => Promise<void>;
  /** The list of conversations changed on the server. */
  conversationsChanged: () => Promise<void>;
  openPromptDialog: PromptDialog;
  request: WorkspaceRequest;
  setError: (message: string | null) => void;
}

/** Project catalogue actions: open a local path, clone from GitHub, import a planning zip, rename, delete. */
export function useProjectActions(params: UseProjectActionsParams) {
  const {
    activeProject,
    activeProjectId,
    localPath,
    setLocalPath,
    setProjects,
    setActiveProjectId,
    setActiveSessionId,
    updateSession,
    loadTree,
    refreshGitStatus,
    finalizeProjectRemoval,
    removeConversationsOf,
    conversationsChanged,
    openPromptDialog,
    request,
    setError,
  } = params;
  const [repoUrl, setRepoUrl] = useState('');
  const [projectNameInput, setProjectNameInput] = useState('');
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [projectToDelete, setProjectToDelete] = useState<CodeSpaceProject | null>(null);
  const [isDeletingProject, setIsDeletingProject] = useState(false);
  const [zipSummary, setZipSummary] = useState<string | null>(null);

  useEffect(() => {
    setProjectNameInput(activeProject?.name ?? '');
  }, [activeProject?.name]);

  const addProject = useCallback(
    async (project: CodeSpaceProject) => {
      const nextProject = { ...project, active: true };
      // Motivation vs Logic: If the user re-opens a folder (or re-pastes the same GitHub URL) we
      // want to refresh the existing sidebar row instead of stacking a second duplicate. Dedup by
      // the normalized rootPath/repoUrl so two rows pointing at the same project collapse into
      // one, and purge any stale IndexedDB rows whose ids differ from the surviving entry.
      const nextDedupKey = getCodeSpaceProjectDedupKey(nextProject);
      let staleIdsToDelete: string[] = [];
      setProjects((current) => {
        const merged = [nextProject, ...current.map((item) => ({ ...item, active: false }))];
        const { kept, removed } = dedupeCodeSpaceProjects(merged);
        staleIdsToDelete = removed
          .filter((item) => item.id !== nextProject.id && getCodeSpaceProjectDedupKey(item) === nextDedupKey)
          .map((item) => item.id);
        return kept;
      });
      for (const staleId of staleIdsToDelete) {
        void deleteCodeSpaceProject(staleId);
      }
      setActiveProjectId(nextProject.id);
      await saveCodeSpaceProject(nextProject);
      void loadTree(nextProject, '');
      void refreshGitStatus(nextProject);
    },
    [loadTree, refreshGitStatus, setActiveProjectId, setProjects],
  );

  const openLocalProject = useCallback(
    async (pathOverride?: string) => {
      const candidate = (pathOverride ?? localPath).trim();
      if (!candidate) return;
      const project = createCodeSpaceProject({
        name: projectNameFromPath(candidate),
        sourceType: 'local',
        rootPath: candidate,
        source: { sourceType: 'local', repoPath: candidate, authMode: 'none' },
      });
      setLocalPath(candidate);
      await addProject(project);
    },
    [addProject, localPath],
  );

  const cloneGithubProject = useCallback(
    async (urlOverride?: string) => {
      const candidate = (urlOverride ?? repoUrl).trim();
      if (!candidate) return;
      setError(null);
      setRepoUrl(candidate);
      try {
        // A clone can legitimately take minutes, so this request gets a longer deadline than the default.
        const res = await request('/api/repo/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: { sourceType: 'github', repoPath: '', repoUrl: candidate, authMode: 'none' } }),
          timeoutMs: 5 * 60_000,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? 'Clone failed');
        const project = createCodeSpaceProject({
          name: projectNameFromPath(data.resolved),
          sourceType: 'github',
          rootPath: data.resolved,
          repoRef: data.clonedFrom,
          source: { sourceType: 'github', repoPath: data.resolved, repoUrl: candidate, authMode: 'none' },
        });
        await addProject(project);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [addProject, repoUrl, request, setError],
  );

  const promptToCloneGithub = useCallback(async () => {
    const selection = await openPromptDialog({
      title: 'Clone GitHub repository',
      description: 'Paste an HTTPS or SSH URL. Codoptic clones the repo and adds it as a new project.',
      label: 'Repository URL',
      placeholder: 'https://github.com/owner/repo.git',
      confirmLabel: 'Clone repository',
      helperText: 'Press Enter to clone or Escape to cancel.',
      selectOnOpen: false,
    });
    if (!selection) return;
    await cloneGithubProject(selection);
  }, [cloneGithubProject, openPromptDialog]);

  // Motivation vs Logic: Allow project icons to trigger the same rename endpoint so the stored path and labels stay in sync.
  const renameProjectInternal = useCallback(
    async (project: CodeSpaceProject, nextName: string, listed = true) => {
      if (!project.rootPath) {
        setError('Unable to rename project without a root path');
        return;
      }
      const parent = parentPath(project.rootPath);
      if (!parent) {
        setError('Unable to rename the root folder');
        if (project.id === activeProjectId) setProjectNameInput(project.name);
        return;
      }
      const currentFolder = basename(project.rootPath);
      setRenamingProjectId(project.id);
      setError(null);
      try {
        const res = await request('/api/code-space/files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rename', rootPath: parent, path: currentFolder, nextPath: nextName }),
        });
        const data = await res.json();
        if (res.status === 404) throw new Error(`${project.rootPath} is no longer on this Mac, so it cannot be renamed. You can remove it from the list.`);
        if (!res.ok) throw new Error(data.error ?? 'Rename failed');
        const nextRootPath = joinPathSegments(parent, nextName);
        await changeConversationList({ action: 'move', from: project.rootPath, to: nextRootPath }).then(conversationsChanged, (err: Error) => setError(err.message));
        const nextProject = {
          ...project,
          name: nextName,
          rootPath: nextRootPath,
          source: project.source ? { ...project.source, repoPath: nextRootPath } : undefined,
          updatedAt: Date.now(),
        };
        // A folder that is only known from its conversations is not one of the projects, and stays that way.
        if (!listed) return;
        setProjects((current) => current.map((item) => (item.id === nextProject.id ? nextProject : item)));
        await saveCodeSpaceProject(nextProject);
        if (project.id === activeProjectId) {
          setLocalPath(nextRootPath);
          setProjectNameInput(nextName);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        if (project.id === activeProjectId) setProjectNameInput(project.name);
      } finally {
        setRenamingProjectId(null);
      }
    },
    [activeProjectId, conversationsChanged, request, setError, setProjects],
  );

  const commitProjectRename = useCallback(async () => {
    if (!activeProject) return;
    const nextName = projectNameInput.trim();
    if (!nextName || nextName === activeProject.name) {
      setProjectNameInput(activeProject.name);
      return;
    }
    await renameProjectInternal(activeProject, nextName);
  }, [activeProject, projectNameInput, renameProjectInternal]);

  const promptProjectRename = useCallback(
    async (project: CodeSpaceProject, listed = true) => {
      const candidate = await openPromptDialog({
        title: 'Rename project',
        description: `Renames the project folder for ${project.name}.`,
        label: 'Project name',
        defaultValue: project.name,
        confirmLabel: 'Rename project',
        validate: (value) => (value.includes('/') || value.includes('\\') ? 'Project names cannot contain slashes.' : null),
        selectOnOpen: true,
      });
      if (!candidate || candidate === project.name) return;
      void renameProjectInternal(project, candidate, listed);
    },
    [openPromptDialog, renameProjectInternal],
  );

  const confirmProjectDeletion = useCallback(async () => {
    if (!projectToDelete) return;
    setIsDeletingProject(true);
    setError(null);
    try {
      await removeConversationsOf(projectToDelete);
      finalizeProjectRemoval(projectToDelete.id);
      await deleteCodeSpaceProject(projectToDelete.id);
      setProjectToDelete(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsDeletingProject(false);
    }
  }, [finalizeProjectRemoval, projectToDelete, removeConversationsOf, setError]);

  const uploadPlanningZip = useCallback(
    async (file: File) => {
      setZipSummary(null);
      setError(null);
      try {
        const form = new FormData();
        form.append('file', file);
        const res = await request('/api/code-space/plan-zip', { method: 'POST', body: form, timeoutMs: 120_000 });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? 'Planning zip validation failed');
          return;
        }
        const project = createCodeSpaceProject({
          name: file.name.replace(/\.zip$/i, ''),
          sourceType: 'zip',
          repoRef: file.name,
        });
        await addProject(project);
        const session = createSession(project.id, `Fresh start: ${project.name}`, 'fresh-start');
        const contextList = data.contextFiles?.map((entry: { path: string }) => `- ${entry.path}`).join('\n') ?? '';
        session.messages = [
          {
            id: nowId('msg'),
            role: 'system',
            content: `Fresh Start upload loaded ${data.planningFiles.length} planning file(s) and ${data.dslOrCodeFiles.length} DSL/code file(s).\n${contextList}`,
            createdAt: Date.now(),
          },
        ];
        session.plan = [
          'Read planning markdown first and extract acceptance criteria.',
          'Map DSL/code files to implementation tasks.',
          'Create scaffolding, components, routes, APIs, styling, tests, and docs required by the plan.',
          'Validate each TODO against the uploaded plan before marking it complete.',
        ];
        session.todos = session.plan.map((text, index) => ({ id: `fresh:${index}`, text, done: false }));
        updateSession(session);
        setActiveSessionId(session.id);
        setZipSummary(`Loaded ${data.planningFiles.length} planning file(s), ${data.dslOrCodeFiles.length} DSL/code file(s).`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [addProject, request, setActiveSessionId, setError, updateSession],
  );

  return {
    repoUrl,
    setRepoUrl,
    projectNameInput,
    setProjectNameInput,
    renamingProjectId,
    projectToDelete,
    setProjectToDelete,
    isDeletingProject,
    zipSummary,
    addProject,
    openLocalProject,
    cloneGithubProject,
    promptToCloneGithub,
    commitProjectRename,
    promptProjectRename,
    confirmProjectDeletion,
    uploadPlanningZip,
  };
}
