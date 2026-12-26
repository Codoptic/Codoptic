'use client';

import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { detectCodeSpaceLanguage, type CodeSpaceEditorTab, type CodeSpaceProject } from '@/lib/code-space/core';
import { deleteCodeSpaceTab, saveCodeSpaceTab } from '@/lib/code-space/persistence';
import type { useAppDialogs } from '@/components/shared/useAppDialogs';

type UseAppDialogs = ReturnType<typeof useAppDialogs>;
import { dirname, nowId } from './helpers';
import type { FilePayload } from './types';
import type { WorkspaceRequest } from './useRequestScope';

type PromptDialog = UseAppDialogs['prompt'];
type ConfirmDialog = UseAppDialogs['confirm'];

export interface UseEditorFilesParams {
  projects: CodeSpaceProject[];
  activeProject: CodeSpaceProject | null;
  tabs: CodeSpaceEditorTab[];
  setTabs: Dispatch<SetStateAction<CodeSpaceEditorTab[]>>;
  activeTab: CodeSpaceEditorTab | null;
  setActiveTabId: Dispatch<SetStateAction<string | null>>;
  loadTree: (project: CodeSpaceProject, folderPath?: string) => Promise<void>;
  refreshGitStatus: (project: CodeSpaceProject) => Promise<void>;
  openPromptDialog: PromptDialog;
  openConfirmDialog: ConfirmDialog;
  request: WorkspaceRequest;
  /** Brings the editor into view: files are opened from the conversation, the changes list and the palette too. */
  onFileOpened: () => void;
  setError: (message: string | null) => void;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Editor tabs, file contents and the file/folder operations behind the explorer and tab toolbar. */
export function useEditorFiles(params: UseEditorFilesParams) {
  const {
    projects,
    activeProject,
    tabs,
    setTabs,
    activeTab,
    setActiveTabId,
    loadTree,
    refreshGitStatus,
    openPromptDialog,
    openConfirmDialog,
    request,
    onFileOpened,
    setError,
  } = params;
  const [fileContents, setFileContents] = useState<Record<string, FilePayload>>({});
  const [saveConflict, setSaveConflict] = useState<{ tabId: string; currentHash: string } | null>(null);
  const fileContentsRef = useRef<Record<string, FilePayload>>({});
  const loadingFileIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    fileContentsRef.current = fileContents;
  }, [fileContents]);

  const loadFilePayload = useCallback(
    async (project: CodeSpaceProject, filePath: string): Promise<FilePayload> => {
      if (!project.rootPath) throw new Error('Unable to open a file without a project root');
      const res = await request('/api/code-space/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'read', rootPath: project.rootPath, path: filePath }),
      });
      const data = (await res.json()) as FilePayload & { error?: string };
      if (!res.ok) throw new Error(data.error ?? 'Could not open file');
      return data;
    },
    [request],
  );

  const ensureFileContent = useCallback(
    async (project: CodeSpaceProject, tab: CodeSpaceEditorTab) => {
      if (!project.rootPath) return null;
      const cached = fileContentsRef.current[tab.id];
      if (cached) return cached;
      if (loadingFileIdsRef.current.has(tab.id)) return null;
      loadingFileIdsRef.current.add(tab.id);
      try {
        const data = await loadFilePayload(project, tab.path);
        setFileContents((current) => (current[tab.id] ? current : { ...current, [tab.id]: data }));
        return data;
      } finally {
        loadingFileIdsRef.current.delete(tab.id);
      }
    },
    [loadFilePayload],
  );

  // Motivation vs Logic: markdown preview is a tab-level state, not a one-off render choice, so the opener restores preview by default for new markdown tabs and preserves an explicit user override when reopening an existing tab.
  const openFile = useCallback(
    async (project: CodeSpaceProject, filePath: string, options?: { preview?: boolean }) => {
      if (!project.rootPath) return;
      onFileOpened();
      const existing = tabs.find((tab) => tab.projectId === project.id && tab.path === filePath);
      if (existing) {
        if (typeof options?.preview === 'boolean' && existing.preview !== options.preview) {
          const nextTab = { ...existing, preview: options.preview };
          setTabs((current) => current.map((tab) => (tab.id === nextTab.id ? nextTab : tab)));
          void saveCodeSpaceTab(nextTab);
        }
        setActiveTabId(existing.id);
        void ensureFileContent(project, existing).catch((err) => setError(errorText(err)));
        return;
      }
      setError(null);
      try {
        const data = await loadFilePayload(project, filePath);
        const tab: CodeSpaceEditorTab = {
          id: nowId('tab'),
          projectId: project.id,
          path: filePath,
          language: detectCodeSpaceLanguage(filePath),
          contentHash: data.hash,
          dirty: false,
          pinned: true,
          preview: detectCodeSpaceLanguage(filePath) === 'markdown',
          lastOpenedAt: Date.now(),
        };
        setFileContents((current) => ({ ...current, [tab.id]: data }));
        setTabs((current) => [tab, ...current]);
        setActiveTabId(tab.id);
        await saveCodeSpaceTab(tab);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [ensureFileContent, loadFilePayload, onFileOpened, setActiveTabId, setError, setTabs, tabs],
  );

  /** Reads every open file again except those with unsaved edits. One that is gone is closed. */
  const reloadCleanTabs = useCallback(
    async (project: CodeSpaceProject) => {
      await Promise.all(
        tabs
          .filter((tab) => tab.projectId === project.id && !tab.dirty)
          .map(async (tab) => {
            const data = await loadFilePayload(project, tab.path).catch(() => null);
            if (data) {
              const next = { ...tab, contentHash: data.hash };
              setFileContents((current) => ({ ...current, [tab.id]: data }));
              setTabs((current) => current.map((item) => (item.id === tab.id && !item.dirty ? { ...item, contentHash: data.hash } : item)));
              await saveCodeSpaceTab(next);
              return;
            }
            setTabs((current) => current.filter((item) => item.id !== tab.id));
            await deleteCodeSpaceTab(tab.id);
          }),
      );
    },
    [loadFilePayload, setTabs, tabs],
  );

  const openPlanFile = useCallback(
    async (filePath: string) => {
      if (!activeProject) return;
      await openFile(activeProject, filePath);
    },
    [activeProject, openFile],
  );

  const writeProjectFile = useCallback(
    async (project: CodeSpaceProject, filePath: string, content: string) => {
      if (!project.rootPath) throw new Error('Unable to write a file without a project root');
      const res = await request('/api/code-space/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'write', rootPath: project.rootPath, path: filePath, content }),
      });
      const data = (await res.json()) as { error?: string; hash?: string };
      if (!res.ok) throw new Error(data.error ?? `Could not write ${filePath}`);
      return data;
    },
    [request],
  );

  useEffect(() => {
    // Root Cause vs Logic: the plan card already falls back to dispatching a custom event when no direct callback is supplied,
    // but the workspace never subscribed to that event, so "View plan..." was a dead click. Reuse the normal file opener here
    // so plan artifacts open in the editor tab just like files from the tree, and keep the custom-event bridge for compatibility.
    const onOpenPlanFile = (event: Event) => {
      const filePath = (event as CustomEvent<{ filePath?: string }>).detail?.filePath;
      if (!filePath) return;
      void openPlanFile(filePath);
    };
    window.addEventListener('code-space:open-plan-file', onOpenPlanFile as EventListener);
    return () => window.removeEventListener('code-space:open-plan-file', onOpenPlanFile as EventListener);
  }, [openPlanFile]);

  useEffect(() => {
    // Keep tree mutations in sync even when they come from the explorer's portal-mounted menu.
    const onRefreshTree = (event: Event) => {
      const { projectId, rootPath, folderPath = '' } =
        (event as CustomEvent<{ projectId?: string; rootPath?: string; folderPath?: string }>).detail ?? {};
      const project =
        (projectId ? projects.find((item) => item.id === projectId) : null) ??
        (rootPath ? projects.find((item) => item.rootPath === rootPath) : null) ??
        activeProject;
      if (!project?.rootPath) return;
      void loadTree(project, folderPath);
      void loadTree(project, '');
      void refreshGitStatus(project);
    };
    window.addEventListener('code-space:refresh-tree', onRefreshTree as EventListener);
    return () => window.removeEventListener('code-space:refresh-tree', onRefreshTree as EventListener);
  }, [activeProject, loadTree, projects, refreshGitStatus]);

  /** Writes one tab's content, expecting the disk to still hold `expectedHash`. A refusal for a changed file is kept as a choice for the person. */
  const writeTab = useCallback(
    async (tab: CodeSpaceEditorTab, payload: FilePayload, expectedHash: string | undefined) => {
      if (!activeProject?.rootPath) return;
      setError(null);
      try {
        const res = await request('/api/code-space/files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'write',
            rootPath: activeProject.rootPath,
            path: tab.path,
            content: payload.content,
            expectedHash,
          }),
        });
        const data = await res.json();
        if (res.status === 409 && data.code === 'CONFLICT' && typeof data.currentHash === 'string') {
          setSaveConflict({ tabId: tab.id, currentHash: data.currentHash });
          setError('This file changed on disk after you opened it. Keep your version or reload the file from disk.');
          return;
        }
        if (!res.ok) throw new Error(data.error ?? 'Save failed');
        const nextTab = { ...tab, contentHash: data.hash, dirty: false, lastOpenedAt: Date.now() };
        setTabs((current) => current.map((item) => (item.id === nextTab.id ? nextTab : item)));
        setFileContents((current) => ({ ...current, [tab.id]: { ...payload, hash: data.hash } }));
        await saveCodeSpaceTab(nextTab);
        void refreshGitStatus(activeProject);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [activeProject, refreshGitStatus, request, setError, setTabs],
  );

  const saveActiveFile = useCallback(async () => {
    if (!activeProject?.rootPath || !activeTab) return;
    const payload = fileContents[activeTab.id];
    if (!payload) return;
    setSaveConflict(null);
    await writeTab(activeTab, payload, activeTab.contentHash);
  }, [activeProject, activeTab, fileContents, setError, writeTab]);

  /** The choice after a refused save: `keep` writes the person's text over the newer file, `reload` takes the disk's text. */
  const resolveSaveConflict = useCallback(
    async (choice: 'keep' | 'reload') => {
      const conflict = saveConflict;
      const tab = tabs.find((item) => item.id === conflict?.tabId);
      const project = tab ? projects.find((item) => item.id === tab.projectId) ?? activeProject : null;
      if (!conflict || !tab || !project?.rootPath) return;
      setSaveConflict(null);
      const payload = fileContents[tab.id];
      if (choice === 'keep') {
        if (payload) await writeTab(tab, payload, conflict.currentHash);
        return;
      }
      setError(null);
      try {
        const data = await loadFilePayload(project, tab.path);
        const nextTab = { ...tab, contentHash: data.hash, dirty: false, lastOpenedAt: Date.now() };
        setFileContents((current) => ({ ...current, [tab.id]: data }));
        setTabs((current) => current.map((item) => (item.id === tab.id ? nextTab : item)));
        await saveCodeSpaceTab(nextTab);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [activeProject, fileContents, loadFilePayload, projects, saveConflict, setError, setTabs, tabs, writeTab],
  );

  const runFileAction = useCallback(
    async (body: Record<string, unknown>) => {
      if (!activeProject?.rootPath) return;
      setError(null);
      try {
        const res = await request('/api/code-space/files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rootPath: activeProject.rootPath, ...body }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? 'File operation failed');
        const folder = typeof body.path === 'string' ? dirname(body.path) : '';
        await loadTree(activeProject, folder);
        await loadTree(activeProject, '');
        void refreshGitStatus(activeProject);
      } catch (err) {
        setError(errorText(err));
      }
    },
    [activeProject, loadTree, refreshGitStatus, request, setError],
  );

  // Motivation vs Logic: the toolbar file actions used to call `window.prompt`/`window.confirm`
  // directly, which broke focus, leaked the page origin, and looked alien next to the editor
  // chrome. They now route through the shared dialog hook so the experience matches every other
  // mutation in Code Space.
  const createFile = useCallback(async () => {
    const target = await openPromptDialog({
      title: 'Create file',
      description: 'Provide a path relative to the project root (e.g. src/components/Button.tsx).',
      label: 'File path',
      placeholder: 'path/to/file.ts',
      confirmLabel: 'Create file',
      selectOnOpen: false,
    });
    if (!target) return;
    void runFileAction({ action: 'write', path: target, content: '' });
  }, [openPromptDialog, runFileAction]);

  const createFolder = useCallback(async () => {
    const target = await openPromptDialog({
      title: 'Create folder',
      description: 'Provide a path relative to the project root (e.g. src/components/widgets).',
      label: 'Folder path',
      placeholder: 'path/to/folder',
      confirmLabel: 'Create folder',
      selectOnOpen: false,
    });
    if (!target) return;
    void runFileAction({ action: 'mkdir', path: target });
  }, [openPromptDialog, runFileAction]);

  const renameActiveFile = useCallback(async () => {
    if (!activeTab) return;
    const target = await openPromptDialog({
      title: 'Rename file',
      description: 'Provide the new project-relative path. Existing folders along the path will be reused.',
      label: 'New file path',
      defaultValue: activeTab.path,
      confirmLabel: 'Rename file',
      selectOnOpen: true,
    });
    if (!target || target === activeTab.path) return;
    void runFileAction({ action: 'rename', path: activeTab.path, nextPath: target });
    const nextLanguage = detectCodeSpaceLanguage(target);
    const nextTab = {
      ...activeTab,
      path: target,
      language: nextLanguage,
      preview: nextLanguage === 'markdown' ? (activeTab.language === 'markdown' ? activeTab.preview : true) : false,
    };
    setTabs((current) => current.map((tab) => (tab.id === activeTab.id ? nextTab : tab)));
    void saveCodeSpaceTab(nextTab);
  }, [activeTab, openPromptDialog, runFileAction, setTabs]);

  const duplicateActiveFile = useCallback(async () => {
    if (!activeTab) return;
    const target = await openPromptDialog({
      title: 'Duplicate file',
      description: `Copy ${activeTab.path} to a new project-relative path.`,
      label: 'New file path',
      defaultValue: `${activeTab.path}.copy`,
      confirmLabel: 'Duplicate file',
      selectOnOpen: true,
    });
    if (!target) return;
    void runFileAction({ action: 'duplicate', path: activeTab.path, nextPath: target });
  }, [activeTab, openPromptDialog, runFileAction]);

  const deleteActiveFile = useCallback(async () => {
    if (!activeTab) return;
    const accepted = await openConfirmDialog({
      title: 'Delete file',
      message: `Delete ${activeTab.path}? This cannot be undone here.`,
      confirmLabel: 'Delete file',
    });
    if (!accepted) return;
    const tabIdToRemove = activeTab.id;
    void runFileAction({ action: 'delete', path: activeTab.path });
    setTabs((current) => current.filter((tab) => tab.id !== tabIdToRemove));
    setActiveTabId(null);
    // Root Cause vs Logic: file deletions previously kept their tab rows in IndexedDB, so they popped back after refresh; delete the persisted entry too.
    void deleteCodeSpaceTab(tabIdToRemove);
  }, [activeTab, openConfirmDialog, runFileAction, setActiveTabId, setTabs]);

  const toggleActiveTabPreview = useCallback(() => {
    if (!activeTab || activeTab.language !== 'markdown') return;
    const nextTab = { ...activeTab, preview: !activeTab.preview };
    setTabs((current) => current.map((tab) => (tab.id === nextTab.id ? nextTab : tab)));
    void saveCodeSpaceTab(nextTab);
  }, [activeTab, setTabs]);

  const onEditorChange = useCallback(
    (value?: string) => {
      if (!activeTab) return;
      const content = value ?? '';
      setFileContents((current) => ({
        ...current,
        [activeTab.id]: {
          ...(current[activeTab.id] ?? { path: activeTab.path, hash: activeTab.contentHash, modifiedAt: Date.now() }),
          content,
        },
      }));
      setTabs((current) =>
        current.map((tab) => (tab.id === activeTab.id ? { ...tab, dirty: content !== fileContents[activeTab.id]?.content || tab.dirty } : tab)),
      );
    },
    [activeTab, fileContents, setTabs],
  );

  // Root Cause vs Logic: after a refresh, the tab list can rehydrate before its file payload does, which left Monaco mounted against an empty string until the user reselected the file. We restore the file payload as soon as the active tab is known so the editor always comes back with the real content instead of a blank surface.
  const activeTabProject = activeTab ? projects.find((project) => project.id === activeTab.projectId) ?? activeProject : null;
  useEffect(() => {
    if (!activeTab || !activeTabProject?.rootPath) return;
    if (fileContentsRef.current[activeTab.id]) return;
    void ensureFileContent(activeTabProject, activeTab).catch((err) => setError(errorText(err)));
  }, [activeTab, activeTabProject, ensureFileContent, setError]);

  return {
    fileContents,
    setFileContents,
    loadingFileIdsRef: loadingFileIdsRef as MutableRefObject<Set<string>>,
    activeTabProject,
    loadFilePayload,
    openFile,
    openPlanFile,
    reloadCleanTabs,
    writeProjectFile,
    saveActiveFile,
    /** A save the disk refused, for the open tab, with the choice that settles it. */
    saveConflict: saveConflict && tabs.some((tab) => tab.id === saveConflict.tabId) ? saveConflict : null,
    resolveSaveConflict,
    createFile,
    createFolder,
    renameActiveFile,
    duplicateActiveFile,
    deleteActiveFile,
    toggleActiveTabPreview,
    onEditorChange,
  };
}
