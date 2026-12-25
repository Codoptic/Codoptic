'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import { providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import { useDiagramStore } from '@/lib/state/store';
import { writeUiPreference } from '@/lib/state/uiPreferences';
import { configureMonacoForCodeFiles } from '@/components/editor/monacoDefaults';
import {
  dedupeCodeSpaceProjects,
  type CodeSpaceBottomTab,
  type CodeSpaceEditorTab,
  type CodeSpaceProject,
} from '@/lib/code-space/core';
import { DEFAULT_CODE_SPACE_AGENT_MODE, normalizeCodeSpaceAgentMode, type CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import { DEFAULT_CODE_SPACE_EXECUTION_POLICY, type CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';
import { BottomPanel } from '@/components/code-space/BottomPanel';
import {
  deleteCodeSpaceProject,
  readCodeSpacePreferences,
  readCodeSpaceProjects,
  readCodeSpaceSessions,
  readCodeSpaceTabs,
  writeCodeSpacePreferences,
} from '@/lib/code-space/persistence';
import { registerDslLanguage } from '@/components/editor/dslLanguage';
import { AgentPanel, type RuntimeScaleProfile } from '@/components/code-space/AgentPanel';
import { CodeSpaceWorkspaceEnhancements } from '@/components/code-space/CodeSpaceWorkspaceEnhancements';
import { countDiffLines } from '@/components/code-space/diffHunks';
import { SessionRenameDialog } from '@/components/shared/SessionRenameDialog';
import { useAppDialogs } from '@/components/shared/useAppDialogs';
import { useMentionIndex } from '@/lib/code-space/mentions/useMentionIndex';
import { createCodeSpaceProject, type CodeSpaceAgentSession, type CodeSpaceTreeNode } from '@/lib/code-space/core';
import { readCodeSpaceSourceTarget } from '@/lib/code-space/sourceLink';
import { clearPendingReveal, getPendingReveal, requestReveal } from '@/lib/code-space/sourceReveal';
import { performEditPromptRewind } from './workspace/editPromptRewind';
import { createSession, extractChangedLineNumbers, mergeById, nowId, projectNameFromPath } from './workspace/helpers';
import { buildBranchSession, planBranch } from './workspace/branchConversation';
import { codeSpacePaletteCommands } from './workspace/paletteCommands';
import { useRegisterPaletteCommands } from '@/components/command-palette/CommandPaletteProvider';
import {
  DeleteProjectDialog,
  DiffConfirmationDialog,
  FolderBrowserDialog,
  FreshStartDialog,
  KnowledgeGraphDialog,
  ProviderConfigDialog,
} from './workspace/WorkspaceDialogs';
import { EditorBreadcrumbs, EditorTabStrip } from './workspace/EditorChrome';
import { EditorSurface } from './workspace/EditorSurface';
import { ExplorerSidebar } from './workspace/ExplorerSidebar';
import { useAddMcpPlugin } from './workspace/useAddMcpPlugin';
import { ImportAgentSetupDialog } from './workspace/ImportAgentSetupDialog';
import { useAgentRun } from './workspace/useAgentRun';
import { useEditorFiles } from './workspace/useEditorFiles';
import { useFolderBrowser } from './workspace/useFolderBrowser';
import { usePatchReview } from './workspace/usePatchReview';
import { useProjectActions } from './workspace/useProjectActions';
import { useProjectGit } from './workspace/useProjectGit';
import { useProjectTree } from './workspace/useProjectTree';
import { useRequestScope } from './workspace/useRequestScope';
import { useSessionStore } from './workspace/useSessionStore';
import { fitPanelWidths } from './workspace/panelWidths';

/** Current window width, updated on resize. Starts wide so server and first client render agree. */
function useViewportWidth(): number {
  const [width, setWidth] = useState(1280);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return width;
}

export function CodeSpaceWorkspace() {
  const setMode = useDiagramStore((s) => s.setMode);
  const theme = useDiagramStore((s) => s.theme);
  const provider = useDiagramStore((s) => s.provider);
  // Motivation vs Logic: replaces every `window.prompt`/`window.confirm` flow in this workspace
  // with portal-mounted modals so renames, deletes, and clones share consistent in-app chrome
  // instead of leaking the page origin in the native browser dialog.
  const { prompt: openPromptDialog, confirm: openConfirmDialog, alert: openAlertDialog, dialogs: appDialogs } = useAppDialogs();

  const [projects, setProjects] = useState<CodeSpaceProject[]>([]);
  const [tabs, setTabs] = useState<CodeSpaceEditorTab[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [agentMode, setAgentMode] = useState<CodeSpaceAgentMode>(DEFAULT_CODE_SPACE_AGENT_MODE);
  const [promptDraft, setPromptDraft] = useState('');
  const [promptDraftVersion, setPromptDraftVersion] = useState(0);
  const [leftVisible, setLeftVisibleRaw] = useState(true);
  const [rightVisible, setRightVisibleRaw] = useState(true);
  const viewportWidth = useViewportWidth();
  // Three side-by-side panes (explorer 304 + editor + agent 380) cannot share a phone; there one pane shows at a time.
  const narrow = viewportWidth < 768;
  const setLeftVisible = useCallback((next: boolean | ((value: boolean) => boolean)) => {
    setLeftVisibleRaw((current) => {
      const value = typeof next === 'function' ? next(current) : next;
      if (value && narrow) setRightVisibleRaw(false);
      return value;
    });
  }, [narrow]);
  const setRightVisible = useCallback((next: boolean | ((value: boolean) => boolean)) => {
    setRightVisibleRaw((current) => {
      const value = typeof next === 'function' ? next(current) : next;
      if (value && narrow) setLeftVisibleRaw(false);
      return value;
    });
  }, [narrow]);
  const [leftWidth, setLeftWidth] = useState(304);
  const [rightWidth, setRightWidth] = useState(380);
  const [bottomVisible, setBottomVisible] = useState(true);
  const [bottomActiveTab, setBottomActiveTab] = useState<CodeSpaceBottomTab>('output');
  const [minimapEnabled, setMinimapEnabled] = useState(false);
  const [wordWrap, setWordWrap] = useState(true);
  const [revealHidden, setRevealHidden] = useState(false);
  /** Counts editor mounts: the editor often mounts after the file's content has arrived. */
  const [editorMounts, setEditorMounts] = useState(0);
  const [localPath, setLocalPath] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [providerConfigOpen, setProviderConfigOpen] = useState(false);
  const [importSetupOpen, setImportSetupOpen] = useState(false);
  const [knowledgeGraphModalOpen, setKnowledgeGraphModalOpen] = useState(false);
  const [codeSpaceInstruction, setCodeSpaceInstruction] = useState(() => readCodeSpacePreferences().instruction ?? '');
  const [error, setError] = useState<string | null>(null);
  const [sessionRenameTarget, setSessionRenameTarget] = useState<CodeSpaceAgentSession | null>(null);
  const [sessionRenameInput, setSessionRenameInput] = useState('');
  const [executionPolicy, setExecutionPolicy] = useState<CodeSpaceExecutionPolicy>(DEFAULT_CODE_SPACE_EXECUTION_POLICY);
  const [scaleProfile, setScaleProfile] = useState<RuntimeScaleProfile>('deep');

  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const projectsRef = useRef<CodeSpaceProject[]>([]);
  const tabsRef = useRef<CodeSpaceEditorTab[]>([]);
  const executionPolicyRef = useRef<CodeSpaceExecutionPolicy>(executionPolicy);
  const scaleProfileRef = useRef<RuntimeScaleProfile>(scaleProfile);
  const diffDecorationIdsRef = useRef<string[]>([]);

  const sessionStore = useSessionStore();
  const { sessions, updateSession, patchSession } = sessionStore;
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const activeSession = sessions.find((session) => session.id === activeSessionId && session.projectId === activeProjectId) ?? null;

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  useEffect(() => {
    executionPolicyRef.current = executionPolicy;
  }, [executionPolicy]);
  useEffect(() => {
    scaleProfileRef.current = scaleProfile;
  }, [scaleProfile]);

  // Request scopes come first: effects run in declaration order and the scope creates its abort controllers.
  const { request, requestInProject } = useRequestScope(activeProjectId);
  const { refreshGitStatus, activeProjectKnowledgeGraph, setActiveProjectKnowledgeGraph } = useProjectGit({
    activeProject,
    setProjects,
    requestInProject,
  });
  const { treeChildren, expanded, setExpanded, loadingTree, loadTree, finalizeProjectRemoval } = useProjectTree({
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
    removeSessionsForProject: sessionStore.removeSessionsForProject,
    refreshGitStatus,
    request,
    requestInProject,
    setError,
  });
  const projectActions = useProjectActions({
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
    openPromptDialog,
    request,
    setError,
  });
  const folderBrowser = useFolderBrowser({ localPath, openLocalProject: projectActions.openLocalProject, request, setError });

  // Motivation vs Logic: The @ mention picker needs every project file/folder available, not
  // just the ones the user has expanded in the explorer. We keep flatFilePaths as a seed (so the
  // picker has *something* before the server scan returns) and let useMentionIndex hydrate the
  // full project listing from /api/code-space/mention-index. The hook caches per-rootPath and
  // debounces refreshes.
  const flatFilePaths = useMemo(() => {
    const paths: string[] = [];
    function collect(nodes: CodeSpaceTreeNode[]) {
      for (const node of nodes) {
        if (node.type === 'file') paths.push(node.path);
        if (node.children) collect(node.children);
      }
    }
    for (const nodes of Object.values(treeChildren)) collect(nodes);
    return paths;
  }, [treeChildren]);
  const activeProjectRootPath = activeProject?.rootPath ?? null;
  const mentionIndexHook = useMentionIndex(activeProjectRootPath, { seedPaths: flatFilePaths });
  // Debounced refresh when the explorer tree grows so newly-loaded files appear in suggestions.
  useEffect(() => {
    if (!activeProjectRootPath) return;
    mentionIndexHook.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectRootPath, flatFilePaths.length]);

  const ensureSession = useCallback(() => {
    if (activeSession && activeSession.projectId === activeProjectId) return activeSession;
    const session = createSession(activeProjectId);
    setActiveSessionId(session.id);
    updateSession(session);
    return session;
  }, [activeProjectId, activeSession, updateSession]);

  const editor = useEditorFiles({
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
    setError,
  });
  const handleAddPlugin = useAddMcpPlugin({
    activeProject,
    tabs,
    setTabs,
    setFileContents: editor.setFileContents,
    loadFilePayload: editor.loadFilePayload,
    writeProjectFile: editor.writeProjectFile,
    openFile: editor.openFile,
    loadTree,
    openPromptDialog,
    openAlertDialog,
    setError,
  });

  const patchReview = usePatchReview({
    activeProject,
    activeSession,
    executionPolicy,
    ensureSession,
    patchSession,
    refreshGitStatus,
    setError,
    request,
  });
  const { pendingDiffs, setPendingDiffs, agentChangesets, setAgentChangesets, diffConfirmation, setDiffConfirmation } = patchReview;

  const agentRun = useAgentRun({
    activeProject,
    agentMode,
    tabs,
    codeSpaceInstruction,
    provider,
    diffConfirmation,
    executionPolicyRef,
    scaleProfileRef,
    sessionStore,
    ensureSession,
    sessions,
    activeSessionId,
    getProject: (projectId) => (projectId ? projectsRef.current.find((project) => project.id === projectId) ?? null : null),
    setActiveSessionId,
    setPendingDiffs,
    setAgentChangesets,
    setDiffConfirmation,
    setActiveProjectKnowledgeGraph,
    setAgentMode,
    applyPendingDiff: patchReview.applyPendingDiff,
    refreshGitStatus,
    request,
  });
  const { reattachedSessionIds, reattachInFlightSessions } = agentRun;
  const sessionReattached = !!activeSession && reattachedSessionIds.includes(activeSession.id);
  // A reattached run is live on the server even though this tab did not start it.
  const agentRunning = agentRun.agentRunning || sessionReattached;

  // Page load: a reload no longer cancels a run server-side, so follow any run a restored session still
  // claims is in flight (once per session; see useAgentRun.reattachInFlightSessions).
  const sessionsHydrated = sessionStore.hydrated;
  useEffect(() => {
    if (sessionsHydrated) reattachInFlightSessions();
  }, [sessionsHydrated, reattachInFlightSessions]);

  // ---- preferences + hydration ------------------------------------------------------------------

  useEffect(() => {
    if (!activeSession || activeSession.mode === 'fresh-start') return;
    setAgentMode(normalizeCodeSpaceAgentMode(activeSession.mode));
  }, [activeSession]);

  // Nothing is saved until the saved preferences are read. Saving on mount wrote the defaults over them, and React's
  // development double-run of effects then read those defaults back: a reload reset widths, mode and word wrap.
  const [preferencesRead, setPreferencesRead] = useState(false);

  useEffect(() => {
    const preferences = readCodeSpacePreferences();
    setPreferencesRead(true);
    setActiveProjectId(preferences.activeProjectId ?? null);
    setActiveSessionId(preferences.activeSessionId ?? null);
    setAgentMode(normalizeCodeSpaceAgentMode(preferences.agentMode));
    setLeftVisibleRaw(preferences.leftSidebarVisible ?? true);
    setRightVisibleRaw(preferences.rightSidebarVisible ?? true);
    setLeftWidth(preferences.leftWidth ?? 304);
    setRightWidth(preferences.rightWidth ?? 380);
    setBottomVisible(preferences.bottomPanelVisible ?? true);
    setBottomActiveTab(preferences.bottomActiveTab ?? 'output');
    setMinimapEnabled(preferences.minimapEnabled ?? false);
    setWordWrap(preferences.wordWrap ?? true);
    setRevealHidden(preferences.revealHiddenFiles ?? false);
    setExecutionPolicy(preferences.executionPolicy ?? DEFAULT_CODE_SPACE_EXECUTION_POLICY);
    setCodeSpaceInstruction(preferences.instruction ?? '');

    void Promise.all([readCodeSpaceProjects(), readCodeSpaceSessions(), readCodeSpaceTabs()]).then(
      ([storedProjects, storedSessions, storedTabs]) => {
        // Root Cause vs Logic: Slow preference hydration was overwriting new projects/rows before the user saw them, so keep existing entries and only append the stored metadata.
        // Motivation vs Logic: Older storage can hold two rows that resolve to the same folder (different ids generated before path normalization, or duplicates from re-adds). Dedupe after merge and purge the stale rows from IndexedDB so the sidebar matches what we persist.
        setProjects((current) => {
          const merged = mergeById(current, storedProjects);
          const { kept, removed } = dedupeCodeSpaceProjects(merged);
          const keptIds = new Set(kept.map((project) => project.id));
          for (const stale of removed) {
            if (keptIds.has(stale.id)) continue;
            void deleteCodeSpaceProject(stale.id);
          }
          return kept;
        });
        sessionStore.hydrate(storedSessions);
        setTabs((current) => mergeById(current, storedTabs));
        const firstProject = storedProjects[0];
        if (!preferences.activeProjectId && firstProject) {
          setActiveProjectId((prev) => prev ?? firstProject.id);
        }
        const firstSession = storedSessions[0];
        if (!preferences.activeSessionId && firstSession) {
          setActiveSessionId((prev) => prev ?? firstSession.id);
        }
        const preferredProjectId = preferences.activeProjectId ?? firstProject?.id ?? null;
        const preferredTab =
          (preferences.activeTabId ? storedTabs.find((tab) => tab.id === preferences.activeTabId) : null) ??
          (preferredProjectId ? storedTabs.find((tab) => tab.projectId === preferredProjectId) : null) ??
          storedTabs[0] ??
          null;
        if (preferredTab) {
          setActiveTabId((prev) => prev ?? preferredTab.id);
        }
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!preferencesRead) return;
    writeCodeSpacePreferences({
      activeProjectId,
      activeSessionId,
      activeTabId,
      agentMode,
      executionPolicy,
      leftSidebarVisible: leftVisible,
      rightSidebarVisible: rightVisible,
      leftWidth,
      rightWidth,
      bottomPanelVisible: bottomVisible,
      bottomActiveTab,
      minimapEnabled,
      instruction: codeSpaceInstruction.trim() ? codeSpaceInstruction : undefined,
      wordWrap,
      revealHiddenFiles: revealHidden,
    });
  }, [
    preferencesRead,
    activeProjectId,
    activeSessionId,
    activeTabId,
    agentMode,
    bottomVisible,
    bottomActiveTab,
    codeSpaceInstruction,
    leftVisible,
    leftWidth,
    minimapEnabled,
    revealHidden,
    rightVisible,
    rightWidth,
    wordWrap,
    executionPolicy,
  ]);

  // ---- session actions --------------------------------------------------------------------------

  const handleClarifyingAnswersChange = useCallback(
    (updater: Parameters<NonNullable<React.ComponentProps<typeof AgentPanel>['onClarifyingAnswersChange']>>[0]) => {
      if (!activeSession) return;
      patchSession(activeSession.id, (session) => {
        const current = session.clarifyingQuestionAnswers ?? {};
        const next = typeof updater === 'function' ? updater(current) : updater;
        return { ...session, clarifyingQuestionAnswers: next, updatedAt: Date.now() };
      });
    },
    [activeSession, patchSession],
  );

  // Motivation vs Logic: Keep renaming in the session sidebar, but route the actual edit through a modal so the flow is visible, recoverable, and keyboard-friendly.
  const renameSession = useCallback((session: CodeSpaceAgentSession) => {
    setSessionRenameTarget(session);
    setSessionRenameInput(session.title);
  }, []);

  const closeSessionRenameDialog = useCallback(() => {
    setSessionRenameTarget(null);
    setSessionRenameInput('');
  }, []);

  useEffect(() => {
    if (!sessionRenameTarget) return;
    if (!sessions.some((session) => session.id === sessionRenameTarget.id)) closeSessionRenameDialog();
  }, [closeSessionRenameDialog, sessionRenameTarget, sessions]);

  const handleSessionRenameSave = useCallback(() => {
    if (!sessionRenameTarget) return;
    const nextTitle = sessionRenameInput.trim();
    if (!nextTitle || nextTitle === sessionRenameTarget.title) {
      closeSessionRenameDialog();
      return;
    }
    updateSession({ ...sessionRenameTarget, title: nextTitle, updatedAt: Date.now() });
    closeSessionRenameDialog();
  }, [closeSessionRenameDialog, sessionRenameInput, sessionRenameTarget, updateSession]);

  // Root Cause vs Logic: the previous implementation called `window.confirm` inline, which
  // forced `SessionListSection` to shadow `window.confirm` to avoid a double prompt. The panel
  // now owns the confirmation; this performs the destructive work only.
  const removeSessionRecord = useCallback(
    async (session: CodeSpaceAgentSession) => {
      const remaining = await sessionStore.removeSession(session.id);
      setActiveSessionId((activeId) => (activeId === session.id ? (remaining[0]?.id ?? null) : activeId));
    },
    [sessionStore],
  );

  // Edit-prompt rewind (see performEditPromptRewind): the chat is only cut back when the file restore worked.
  const handleEditPrompt = useCallback(
    async (messageId: string) => {
      const session = activeSession;
      if (!session || agentRunning) return;
      const result = await performEditPromptRewind({
        session,
        messageId,
        restoreCheckpoint: agentRun.restoreRunCheckpoint,
        getLatest: (sessionId) => sessionStore.sessionsRef.current.find((item) => item.id === sessionId),
      });
      if (result.status === 'failed') {
        setError(result.error);
        return;
      }
      if (result.status !== 'rewound') return;
      updateSession(result.session);
      setPendingDiffs([]);
      setAgentChangesets([]);
      setDiffConfirmation(null);
      setPromptDraft(result.draft);
      setPromptDraftVersion((version) => version + 1);
      if (activeProject) void refreshGitStatus(activeProject);
    },
    [activeProject, activeSession, agentRun, agentRunning, refreshGitStatus, sessionStore, setAgentChangesets, setDiffConfirmation, setPendingDiffs, updateSession],
  );

  // Branch from here: a new conversation with the messages up to the chosen one, and the agent's saved memory cut
  // at the same point. Project files are not touched and the original conversation is left as it was.
  const handleBranchFromMessage = useCallback(
    async (messageId: string) => {
      const original = activeSession ? sessionStore.sessionsRef.current.find((item) => item.id === activeSession.id) ?? activeSession : null;
      if (!original) return;
      const plan = planBranch(original, messageId);
      if (!plan.ok) {
        setError(plan.reason);
        return;
      }
      const id = nowId('session');
      let carriedMemory = false;
      try {
        const response = await fetch(`/api/code-space/sessions/${encodeURIComponent(original.id)}/fork`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetSessionId: id, ordinal: plan.ordinal, includeReply: plan.includeReply }),
        });
        const body = (await response.json().catch(() => null)) as { carried?: boolean; error?: string } | null;
        if (!response.ok) {
          setError(body?.error ?? 'The branch could not be created.');
          return;
        }
        carriedMemory = body?.carried === true;
      } catch {
        setError('The branch could not be created. Check the connection and try again.');
        return;
      }
      const branch = buildBranchSession({ original, cutIndex: plan.cutIndex, id, now: Date.now(), carriedMemory });
      sessionStore.updateSession(branch);
      setActiveSessionId(branch.id);
    },
    [activeSession, sessionStore, setActiveSessionId],
  );

  // Command palette actions for this page. They are read when the palette opens, so they reflect the current state.
  useRegisterPaletteCommands(() =>
    codeSpacePaletteCommands({
      sessions,
      activeSessionId,
      hasProject: !!activeProject,
      isRunning: agentRunning,
      agentMode,
      filePaths: flatFilePaths,
      onNewConversation: () => {
        if (!activeProjectId) return;
        const session = createSession(activeProjectId);
        updateSession(session);
        setActiveSessionId(session.id);
      },
      onSwitchConversation: (sessionId) => setActiveSessionId(sessionId),
      onChangeMode: (mode) => handleAgentModeChange(mode),
      onStopRun: () => void agentRun.handleCancelRun(),
      onOpenModelSettings: () => setProviderConfigOpen(true),
      onImportSetup: () => setImportSetupOpen(true),
      onOpenFile: (filePath) => {
        if (activeProject) void editor.openFile(activeProject, filePath);
      },
    }),
  );

  const handleAgentModeChange = useCallback(
    (nextMode: CodeSpaceAgentMode) => {
      setAgentMode(nextMode);
      if (!activeSession) return;
      patchSession(activeSession.id, (session) => ({ ...session, mode: nextMode, updatedAt: Date.now() }));
    },
    [activeSession, patchSession],
  );

  const openDiffFile = useCallback(
    (filePath: string) => {
      if (!activeProject) return;
      void editor.openFile(activeProject, filePath);
    },
    [activeProject, editor],
  );

  // ---- editor chrome ----------------------------------------------------------------------------

  const { saveActiveFile } = editor;
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) {
        if (event.key === 'Escape') setModalOpen(false);
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'b') {
        event.preventDefault();
        setLeftVisible((value) => !value);
      } else if (key === 'i') {
        event.preventDefault();
        setRightVisible((value) => !value);
      } else if (key === 's') {
        event.preventDefault();
        void saveActiveFile();
      } else if (key === '\\') {
        event.preventDefault();
        setBottomVisible((value) => !value);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [saveActiveFile, setLeftVisible, setRightVisible]);

  const onEditorMount: OnMount = (editorInstance, monaco) => {
    editorRef.current = editorInstance as Monaco.editor.IStandaloneCodeEditor;
    monacoRef.current = monaco;
    configureMonacoForCodeFiles(monaco);
    registerDslLanguage(monaco);
    monaco.editor.setTheme(theme === 'light' ? 'codoptic-light' : 'codoptic-dark');
    setEditorMounts((count) => count + 1);
  };

  const routeToSystemDiagram = () => {
    if (!activeProject?.rootPath) return;
    writeUiPreference('repoPath', activeProject.rootPath);
    writeUiPreference('repoSourceType', activeProject.sourceType === 'github' ? 'github' : 'local');
    setMode('multi-layer');
  };

  useEffect(() => {
    const monacoEditor = editorRef.current;
    if (!monacoEditor || !monacoRef.current || !activeTab) return;
    const diff = pendingDiffs.find((item) => item.filePath === activeTab.path);
    const changedLines = extractChangedLineNumbers(diff?.unifiedDiff);
    const decorations = changedLines.map((line) => ({
      range: new monacoRef.current!.Range(line, 1, line, 1),
      options: {
        isWholeLine: true,
        className: 'code-space-diff-added-line',
        glyphMarginClassName: 'code-space-diff-glyph',
      },
    }));
    diffDecorationIdsRef.current = monacoEditor.deltaDecorations(diffDecorationIdsRef.current, decorations);
    return () => {
      diffDecorationIdsRef.current = monacoEditor.deltaDecorations(diffDecorationIdsRef.current, []);
    };
  }, [activeTab, pendingDiffs]);

  const activeContent = activeTab ? editor.fileContents[activeTab.id]?.content ?? '' : '';

  // A diagram node's "Open source" link (/code?root=&file=&line=) opens that project and file once, on load.
  const sourceLinkHandled = useRef(false);
  useEffect(() => {
    if (sourceLinkHandled.current) return;
    const target = readCodeSpaceSourceTarget(window.location.search);
    if (!target) return;
    sourceLinkHandled.current = true;
    if (target.file && target.line) requestReveal({ file: target.file, line: target.line });
    const project = createCodeSpaceProject({
      name: projectNameFromPath(target.root),
      sourceType: 'local',
      rootPath: target.root,
      source: { sourceType: 'local', repoPath: target.root, authMode: 'none' },
    });
    void projectActions
      .addProject(project)
      .then(() => (target.file ? editor.openFile(project, target.file) : undefined))
      .catch((err: unknown) => setError(`Could not open ${target.file || target.root}. ${err instanceof Error ? err.message : 'Check that the folder still exists.'}`));
  }, [editor, projectActions]);

  // The line from that link is shown once its file is the active tab and its content is in the editor.
  useEffect(() => {
    const pending = getPendingReveal();
    const instance = editorRef.current;
    if (!pending || !activeTab || activeTab.path !== pending.file || !activeContent || !instance) return;
    instance.revealLineInCenter(pending.line);
    instance.setPosition({ lineNumber: pending.line, column: 1 });
    clearPendingReveal();
  }, [activeTab, activeContent, editorMounts]);
  const activeTabPayload = activeTab ? editor.fileContents[activeTab.id] ?? null : null;
  const activeTabIsLoading = activeTab ? editor.loadingFileIdsRef.current.has(activeTab.id) : false;
  const activePendingDiff = activeTab ? pendingDiffs.find((item) => item.filePath === activeTab.path) ?? null : null;
  const activePendingDiffCounts = activePendingDiff ? countDiffLines(activePendingDiff.unifiedDiff, activePendingDiff.hunks) : null;
  const breadcrumbs = activeProject && activeTab ? [activeProject.name, ...activeTab.path.split('/').filter(Boolean)] : [];
  // Motivation vs Logic: showing a quick snapshot of the root entries keeps the preview actionable before any file is opened.
  const activeProjectPreviewKey = activeProject ? `${activeProject.id}:` : '';
  const activeProjectPreviewNodes = activeProjectPreviewKey ? treeChildren[activeProjectPreviewKey] ?? [] : [];
  const activeProjectPreviewLoading = activeProjectPreviewKey ? Boolean(loadingTree[activeProjectPreviewKey]) : false;
  const activeProjectPreviewSnapshot = activeProjectPreviewNodes.slice(0, 5);
  const visibleKnowledgeGraph = activeProjectKnowledgeGraph ?? activeSession?.knowledgeGraph ?? null;

  // On a phone exactly one pane shows (agent first, then explorer, else the editor).
  const panels = fitPanelWidths(viewportWidth, leftWidth, rightWidth, leftVisible, rightVisible);
  const showRight = rightVisible;
  const showLeft = leftVisible && (!narrow || !rightVisible);
  const showCenter = !narrow || (!showLeft && !showRight);

  return (
    <main className="code-space-workbench flex min-h-0 flex-1 flex-col overflow-hidden bg-ink-900 text-ink-200 md:flex-row">
      {narrow && (
        <div role="tablist" aria-label="Workspace pane" className="flex shrink-0 border-b border-accent/15 bg-ink-950 text-xs">
          {([
            ['Files', showLeft, () => { setRightVisibleRaw(false); setLeftVisibleRaw(true); }],
            ['Editor', showCenter, () => { setRightVisibleRaw(false); setLeftVisibleRaw(false); }],
            ['Agent', showRight, () => { setLeftVisibleRaw(false); setRightVisibleRaw(true); }],
          ] as const).map(([label, active, select]) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={select}
              className={`flex-1 px-3 py-2 font-medium ${active ? 'border-b-2 border-accent text-accent' : 'text-ink-400 hover:text-ink-200'}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {showLeft && (
        <ExplorerSidebar
          leftWidth={narrow ? '100%' : panels.left}
          projects={projects}
          activeProject={activeProject}
          activeProjectId={activeProjectId}
          setActiveProjectId={setActiveProjectId}
          activeTab={activeTab}
          expanded={expanded}
          setExpanded={setExpanded}
          treeChildren={treeChildren}
          loadingTree={loadingTree}
          loadTree={loadTree}
          openFile={editor.openFile}
          projectSearch={projectSearch}
          setProjectSearch={setProjectSearch}
          localPath={localPath}
          setLocalPath={setLocalPath}
          repoUrl={projectActions.repoUrl}
          setRepoUrl={projectActions.setRepoUrl}
          revealHidden={revealHidden}
          setRevealHidden={setRevealHidden}
          createFile={editor.createFile}
          createFolder={editor.createFolder}
          handleManualOpen={folderBrowser.handleManualOpen}
          cloneGithubProject={() => projectActions.cloneGithubProject()}
          promptProjectRename={projectActions.promptProjectRename}
          setProjectToDelete={projectActions.setProjectToDelete}
        />
      )}

      <section className={`min-w-0 flex-1 flex-col ${showCenter ? 'flex' : 'hidden'}`}>
        <EditorTabStrip
          tabs={tabs}
          setTabs={setTabs}
          activeTab={activeTab}
          activeTabId={activeTabId}
          setActiveTabId={setActiveTabId}
          setLeftVisible={setLeftVisible}
          setRightVisible={setRightVisible}
          onSave={editor.saveActiveFile}
          onRename={editor.renameActiveFile}
          onDuplicate={editor.duplicateActiveFile}
          onDelete={editor.deleteActiveFile}
          onTogglePreview={editor.toggleActiveTabPreview}
        />
        <EditorBreadcrumbs breadcrumbs={breadcrumbs} activePendingDiff={activePendingDiff} activePendingDiffCounts={activePendingDiffCounts} />
        <EditorSurface
          activeTab={activeTab}
          activeTabPayload={activeTabPayload}
          activeTabProject={editor.activeTabProject}
          activeTabIsLoading={activeTabIsLoading}
          activeContent={activeContent}
          activeProject={activeProject}
          activePendingDiff={activePendingDiff}
          theme={theme}
          minimapEnabled={minimapEnabled}
          wordWrap={wordWrap}
          monacoRef={monacoRef}
          acceptPendingHunk={patchReview.acceptPendingHunk}
          rejectPendingHunk={patchReview.rejectPendingHunk}
          acceptAllPendingHunks={patchReview.acceptAllPendingHunks}
          rejectAllPendingHunks={patchReview.rejectAllPendingHunks}
          openFile={editor.openFile}
          onEditorChange={editor.onEditorChange}
          onEditorMount={onEditorMount}
          projectNameInput={projectActions.projectNameInput}
          setProjectNameInput={projectActions.setProjectNameInput}
          commitProjectRename={projectActions.commitProjectRename}
          renamingProjectId={projectActions.renamingProjectId}
          activeProjectPreviewNodes={activeProjectPreviewNodes}
          activeProjectPreviewSnapshot={activeProjectPreviewSnapshot}
          activeProjectPreviewLoading={activeProjectPreviewLoading}
          onFreshStart={() => setModalOpen(true)}
          onOpenFolderBrowser={folderBrowser.openBrowser}
          onCloneGithub={projectActions.promptToCloneGithub}
        />

        {bottomVisible && (
          <BottomPanel
            activeSession={activeSession}
            bottomActiveTab={bottomActiveTab}
            error={error}
            minimapEnabled={minimapEnabled}
            onToggleMinimap={() => setMinimapEnabled((value) => !value)}
            wordWrap={wordWrap}
            onToggleWordWrap={() => setWordWrap((value) => !value)}
            onTabChange={(tab) => setBottomActiveTab(tab)}
            onHide={() => setBottomVisible(false)}
            projectName={activeProject?.name ?? 'No project'}
            projectRoot={activeProject?.rootPath ?? undefined}
          />
        )}
      </section>

      {showRight && (
        <aside className="flex min-h-0 shrink-0 flex-col border-l border-ink-700 bg-ink-900" style={{ width: narrow ? '100%' : panels.right }}>
          <AgentPanel
            session={activeSession}
            pendingApprovals={agentRun.pendingApprovals}
            onApprovalResolved={(toolCallId) => agentRun.setPendingApprovals((current) => current.filter((item) => item.toolCallId !== toolCallId))}
            sessions={sessions.filter((session) => !session.projectId || session.projectId === activeProjectId)}
            projectKnowledgeGraph={activeProjectKnowledgeGraph}
            activeProjectName={activeProject?.name}
            projectRootPath={activeProject?.rootPath ?? undefined}
            isRunning={agentRunning}
            reattached={sessionReattached}
            reconnecting={agentRun.connection?.kind === 'reconnecting' ? { attempt: agentRun.connection.attempt, max: agentRun.connection.maxAttempts } : null}
            toolBudget={activeSession?.toolBudget ?? 50}
            pendingDiffs={pendingDiffs}
            appliedDiffs={agentChangesets}
            providerSummary={`${provider.provider}/${
              providerUsesCustomModel(provider.provider) ? provider.customModel ?? provider.model : provider.model
            }`}
            agentMode={agentMode}
            executionPolicy={executionPolicy}
            scaleProfile={scaleProfile}
            onExecutionPolicyChange={setExecutionPolicy}
            onScaleProfileChange={setScaleProfile}
            onOpenModelConfig={() => setProviderConfigOpen(true)}
            onGenerateDiagram={routeToSystemDiagram}
            onOpenAppPlanner={() => setMode('custom-prompt')}
            onAgentModeChange={handleAgentModeChange}
            canGenerateDiagram={!!activeProject}
            onOpenPlanFile={editor.openPlanFile}
            onOpenKnowledgeGraph={() => setKnowledgeGraphModalOpen(true)}
            onSelectSession={(sessionId) => setActiveSessionId((current) => (current === sessionId ? null : sessionId))}
            onRenameSession={renameSession}
            onDeleteSession={(session) => removeSessionRecord(session)}
            onSubmitPrompt={agentRun.handleRunAgent}
            onSteer={agentRun.handleSteer}
            onEditQueued={agentRun.handleEditQueued}
            onRemoveQueued={agentRun.handleRemoveQueued}
            onClarifyingAnswersChange={handleClarifyingAnswersChange}
            onEditPrompt={(messageId) => void handleEditPrompt(messageId)}
            onBranchFromMessage={(messageId) => void handleBranchFromMessage(messageId)}
            onCancelRun={() => void agentRun.handleCancelRun()}
            onReconnect={() => (activeSession ? agentRun.reconnectSession(activeSession.id) : undefined)}
            onAcceptDiff={(diffId) => void patchReview.acceptAllPendingHunks(diffId)}
            onRejectDiff={patchReview.rejectAllPendingHunks}
            onOpenDiffFile={openDiffFile}
            mentionIndex={mentionIndexHook.index}
            indexStatus={mentionIndexHook.status}
            indexError={mentionIndexHook.error}
            openFiles={tabs.map((tab) => tab.path).filter(Boolean)}
            currentEditorFilePath={activeTab?.path}
            filePaths={flatFilePaths}
            draftPrompt={promptDraft}
            draftPromptVersion={promptDraftVersion}
          />
        </aside>
      )}
      </div>

      {diffConfirmation && <DiffConfirmationDialog diffConfirmation={diffConfirmation} onDecision={(decision) => void agentRun.handleDiffDecision(decision)} />}
      {knowledgeGraphModalOpen && visibleKnowledgeGraph && (
        <KnowledgeGraphDialog graph={visibleKnowledgeGraph} onClose={() => setKnowledgeGraphModalOpen(false)} />
      )}
      {folderBrowser.open && (
        <FolderBrowserDialog
          folderBrowserRoot={folderBrowser.root}
          folderBrowserParent={folderBrowser.parent}
          folderBrowserEntries={folderBrowser.entries}
          folderBrowserLoading={folderBrowser.loading}
          folderBrowserError={folderBrowser.error}
          folderBrowserManualPath={folderBrowser.manualPath}
          setFolderBrowserManualPath={folderBrowser.setManualPath}
          loadFolderBrowserEntries={folderBrowser.loadEntries}
          closeFolderBrowser={folderBrowser.closeBrowser}
          handleFolderBrowserSelect={folderBrowser.selectFolder}
        />
      )}
      {modalOpen && (
        <FreshStartDialog
          zipSummary={projectActions.zipSummary}
          error={error}
          onClose={() => setModalOpen(false)}
          onUploadZip={(file) => void projectActions.uploadPlanningZip(file)}
          onBrainstorm={() => {
            setModalOpen(false);
            setMode('custom-prompt');
          }}
        />
      )}
      {projectActions.projectToDelete && (
        <DeleteProjectDialog
          projectToDelete={projectActions.projectToDelete}
          isDeletingProject={projectActions.isDeletingProject}
          onClose={() => projectActions.setProjectToDelete(null)}
          onConfirm={() => void projectActions.confirmProjectDeletion()}
        />
      )}
      <CodeSpaceWorkspaceEnhancements />
      <SessionRenameDialog
        open={!!sessionRenameTarget}
        currentName={sessionRenameInput}
        onChange={setSessionRenameInput}
        onSave={handleSessionRenameSave}
        onCancel={closeSessionRenameDialog}
      />
      {appDialogs}
      {providerConfigOpen && (
        <ProviderConfigDialog
          codeSpaceInstruction={codeSpaceInstruction}
          onInstructionChange={setCodeSpaceInstruction}
          onClose={() => setProviderConfigOpen(false)}
          onAddPlugin={() => void handleAddPlugin()}
          onImportSetup={() => {
            setProviderConfigOpen(false);
            setImportSetupOpen(true);
          }}
        />
      )}
      {importSetupOpen && activeProject?.rootPath && (
        <ImportAgentSetupDialog rootPath={activeProject.rootPath} onClose={() => setImportSetupOpen(false)} />
      )}
    </main>
  );
}
