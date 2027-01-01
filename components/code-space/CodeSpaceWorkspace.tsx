'use client';

import { EFFORT_ON, effortChoices, effortFromSavedThinking, effortOffLabel as effortOffLabel_, fitEffort, type EffortLevel } from '@/lib/agent/providers/effort';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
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
import { AgentPanel } from '@/components/code-space/AgentPanel';
import { CodeSpaceWorkspaceEnhancements } from '@/components/code-space/CodeSpaceWorkspaceEnhancements';
import { countDiffLines } from '@/components/code-space/diffHunks';
import { useAppDialogs } from '@/components/shared/useAppDialogs';
import { useMentionIndex } from '@/lib/code-space/mentions/useMentionIndex';
import { createCodeSpaceProject, type CodeSpaceAgentSession, type CodeSpaceTreeNode } from '@/lib/code-space/core';
import { readCodeSpaceSourceTarget } from '@/lib/code-space/sourceLink';
import { clearPendingReveal, getPendingReveal, requestReveal } from '@/lib/code-space/sourceReveal';
import { performEditPromptRewind, rewindOnServer } from './workspace/editPromptRewind';
import { createSession, fromSessionPendingDiff, sessionFromElsewhere, extractChangedLineNumbers, mergeById, nowId, projectNameFromPath } from './workspace/helpers';
import { buildBranchSession, planBranch } from './workspace/branchConversation';
import { codeSpacePaletteCommands } from './workspace/paletteCommands';
import { useRegisterPaletteCommands } from '@/components/command-palette/CommandPaletteProvider';
import {
  DeleteProjectDialog,
  FolderBrowserDialog,
  FreshStartDialog,
  KnowledgeGraphDialog,
  ProviderConfigDialog,
} from './workspace/WorkspaceDialogs';
import { EditorBreadcrumbs, EditorTabStrip } from './workspace/EditorChrome';
import { EditorSurface } from './workspace/EditorSurface';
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
import { fitPanelWidths, SESSIONS_WIDTH, WORK_WIDTH } from './workspace/panelWidths';
import { ResizeHandle } from './workspace/ResizeHandle';
import { useSharedMarks } from './workspace/useSharedMarks';
import { changeConversationList, useConversationStates, type ConversationState } from '@/lib/code-space/client/conversationStates';
import { SessionSidebar } from './SessionSidebar';
import { SplitConversations } from './SplitConversations';
import { activate, activeSessionIdOf, closePane, followScreen, openBeside, openBesideOn, readSplit, sideFor, SESSION_DRAG_TYPE, slotOf, writeSplit, type DropSide, type SplitSlot, type SplitState } from './workspace/splitView';
import type { AgentChoice } from './agentChoice';
import { groupConversations } from './sidebarGroups';
import { FileTree } from './FileTree';
import { ChangesPane, fileChanges } from './ChangesPane';
import { KeybindingsDialog } from './CommandDialogs';
import { useShortcutSheet } from './useShortcutSheet';
import { matchesShortcut } from '@/lib/code-space/client/shortcuts';
import { browserStore, folderName } from '@/lib/code-space/client/recentFolders';
import { takePendingRequest } from '@/lib/code-space/client/pendingRequest';
import { lastConversationOf, rememberConversation } from '@/lib/code-space/client/lastConversation';
import { projectIdForRoot } from '@/lib/code-space/core';
import { DetailsPane } from './DetailsPane';
import { TasksPane } from './TasksPane';
import { useTasks } from './useTasks';
import { WorkPanel, type WorkTab } from './WorkPanel';
import { ScreenPane } from '@/components/screen/ScreenPane';
import { SCREEN_ENTRY } from './agentRunFeed';
import { Button, IconButton } from '@/components/ui';
import { X } from 'lucide-react';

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
  const router = useRouter();
  const setMode = useDiagramStore((s) => s.setMode);
  const theme = useDiagramStore((s) => s.theme);
  const provider = useDiagramStore((s) => s.provider);
  const setProvider = useDiagramStore((s) => s.setProvider);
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
  // The conversation an inserted draft is for. Only that conversation's pane takes it, and it is cleared once it is in the composer.
  const [promptDraftSession, setPromptDraftSession] = useState<string | null>(null);
  // Conversations on the left and the work panel on the right, around the run. Where there is no room for both beside it,
  // the conversations open over it; on a phone the work panel is a page of its own.
  const [leftVisible, setLeftVisible] = useState(true);
  // What the person chose for the work panel. Until they choose, it is there once it has something to show.
  const [rightChoice, setRightVisible] = useState<boolean | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [workExpanded, setWorkExpanded] = useState(false);
  const [workTab, setWorkTab] = useState<WorkTab>('changes');
  const [panelDialog, setPanelDialog] = useState<{ which: 'rules' | 'servers'; at: number } | null>(null);
  const [openedCount, setOpenedCount] = useState(0);
  // Split view: two conversations side by side on the desktop. The conversation on screen is always the active pane's.
  const [split, setSplit] = useState<SplitState | null>(null);
  const splitProjectSynced = useRef(false);
  // Which half of the conversation area a dragged conversation would open on (desktop only).
  const [dropSide, setDropSide] = useState<DropSide | null>(null);
  const viewportWidth = useViewportWidth();
  const narrow = viewportWidth < 768;
  const drawer = viewportWidth < 1100;
  const [leftWidth, setLeftWidth] = useState(SESSIONS_WIDTH.usual);
  const [rightWidth, setRightWidth] = useState(WORK_WIDTH.usual);
  const [bottomActiveTab, setBottomActiveTab] = useState<CodeSpaceBottomTab>('terminal');
  const [minimapEnabled, setMinimapEnabled] = useState(false);
  const [wordWrap, setWordWrap] = useState(true);
  const [revealHidden, setRevealHidden] = useState(false);
  /** Counts editor mounts: the editor often mounts after the file's content has arrived. */
  const [editorMounts, setEditorMounts] = useState(0);
  const [localPath, setLocalPath] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [providerConfigOpen, setProviderConfigOpen] = useState(false);
  const [importSetupOpen, setImportSetupOpen] = useState(false);
  const [knowledgeGraphModalOpen, setKnowledgeGraphModalOpen] = useState(false);
  const [codeSpaceInstruction, setCodeSpaceInstruction] = useState(() => readCodeSpacePreferences().instruction ?? '');
  const [error, setError] = useState<string | null>(null);
  /** The conversation being renamed in place, on its row or in the header. */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [executionPolicy, setExecutionPolicy] = useState<CodeSpaceExecutionPolicy>(DEFAULT_CODE_SPACE_EXECUTION_POLICY);
  const [effortLevel, setEffortLevel] = useState<EffortLevel>('off');
  // The last level that was on: `/thinking on` and the Thinking switch go back to it.
  const lastOnEffort = useRef<EffortLevel>(EFFORT_ON);
  // The levels this model takes. A local model keeps its own on/off setting, which is the same switch.
  const effortModel = providerUsesCustomModel(provider.provider) ? provider.customModel ?? provider.model : provider.model;
  const effortOffered = effortChoices(provider.provider, effortModel ?? '');
  const effortOffLabel = effortOffLabel_(provider.provider, effortModel ?? '');
  const effortWanted: EffortLevel = provider.provider === 'local' ? (provider.localThinking ?? true ? EFFORT_ON : 'off') : effortLevel;
  const effort: EffortLevel = fitEffort(effortWanted, effortOffered) ?? 'off';
  const changeEffort = (level: EffortLevel) => {
    if (level !== 'off') lastOnEffort.current = level;
    if (provider.provider === 'local') return setProvider({ localThinking: level !== 'off' });
    setEffortLevel(level);
    writeCodeSpacePreferences({ effort: level, thinking: level !== 'off' });
  };
  const changeThinking = (on: boolean) => changeEffort(on ? lastOnEffort.current : 'off');

  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const projectsRef = useRef<CodeSpaceProject[]>([]);
  const tabsRef = useRef<CodeSpaceEditorTab[]>([]);
  const executionPolicyRef = useRef<CodeSpaceExecutionPolicy>(executionPolicy);
  const diffDecorationIdsRef = useRef<string[]>([]);

  const sessionStore = useSessionStore();
  const { sessions, updateSession, patchSession } = sessionStore;
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const activeSession = sessions.find((session) => session.id === activeSessionId && session.projectId === activeProjectId) ?? null;
  // Before a conversation exists, its own-copy choice is held here until its first message creates it.
  const [ownCopyDraft, setOwnCopyDraft] = useState(false);
  const ownCopyOn = activeSession ? Boolean(activeSession.ownCopy) : ownCopyDraft;
  const setOwnCopy = (on: boolean) => {
    if (activeSession) patchSession(activeSession.id, (current) => ({ ...current, ownCopy: on, updatedAt: Date.now() }));
    else setOwnCopyDraft(on);
  };
  // The branch a new own copy starts from. It is held only until the conversation's copy exists, and dropped when the conversation changes.
  const [copyFromDraft, setCopyFromDraft] = useState<string | null>(null);
  useEffect(() => setCopyFromDraft(null), [activeSessionId]);
  const copyFrom = activeSession?.copyBranch ? null : copyFromDraft;
  // The agent does the work in this conversation. Before its first message, the choice waits here and goes into the new conversation.
  const [agentDraft, setAgentDraft] = useState<AgentChoice | undefined>(undefined);
  const agentOn = activeSession ? activeSession.agent : agentDraft;
  const setAgent = (agent: AgentChoice | undefined) => {
    if (activeSession) patchSession(activeSession.id, (current) => ({ ...current, agent, updatedAt: Date.now() }));
    else setAgentDraft(agent);
  };

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);
  useEffect(() => {
    executionPolicyRef.current = executionPolicy;
  }, [executionPolicy]);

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
  const { states: conversationStates, lookAgain } = useConversationStates();
  const markConversation = useSharedMarks({ sessions, sessionsRef: sessionStore.sessionsRef, states: conversationStates, patchSession, lookAgain, onProblem: setError });
  const removeConversationsOf = async (project: CodeSpaceProject) => {
    const all = groupConversations({ projects, sessions: [], states: conversationStates, filter: '' }).groups.find((group) => group.key === project.id)?.rows ?? [];
    const held = sessions.filter((session) => session.projectId === project.id).map((session) => session.id);
    await changeConversationList({ action: 'remove', sessionIds: [...new Set([...all.map((row) => row.id), ...held])] });
    // Also what this browser stored of them, or they are back under "No project" after a reload.
    for (const id of held) await sessionStore.removeSession(id);
    await lookAgain();
  };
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
    removeConversationsOf,
    conversationsChanged: lookAgain,
    openPromptDialog,
    request,
    setError,
  });
  const folderBrowser = useFolderBrowser({ localPath, openLocalProject: projectActions.openLocalProject, request, setError });
  // A request handed over from Codesign: open its project, then put the words in the message box. They are not sent.
  const [handedOver, setHandedOver] = useState<{ path: string; request: string } | null>(null);
  useEffect(() => {
    const pending = takePendingRequest(browserStore(), Date.now());
    if (pending) setHandedOver({ path: pending.projectPath, request: pending.request });
  }, []);
  useEffect(() => {
    if (!handedOver) return;
    void folderBrowser.openRecent(handedOver.path);
    // Opens the project once per hand-off; the folder browser is stable for this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handedOver]);
  // The start screen's recent folders, each with the conversation it was left on.
  const startFolders = folderBrowser.recent.map((folder) => {
    const id = lastConversationOf(projectIdForRoot(folder.path), sessions, browserStore());
    return { path: folder.path, name: folderName(folder.path), conversation: sessions.find((session) => session.id === id)?.title };
  });
  const shortcuts = useShortcutSheet();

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
  // The other conversation in a split may be in another project: its @-mentions come from that project's own index.
  const otherPaneId = split ? (split.active === 'a' ? split.slots.b : split.slots.a) : null;
  const otherPaneProject = projects.find((project) => project.id === sessions.find((session) => session.id === otherPaneId)?.projectId) ?? null;
  const otherMentionRoot = otherPaneProject?.rootPath && otherPaneProject.rootPath !== activeProjectRootPath ? otherPaneProject.rootPath : null;
  const otherMentionIndex = useMentionIndex(otherMentionRoot);
  // Debounced refresh when the explorer tree grows so newly-loaded files appear in suggestions.
  useEffect(() => {
    if (!activeProjectRootPath) return;
    mentionIndexHook.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectRootPath, flatFilePaths.length]);

  const ensureSession = useCallback(() => {
    if (activeSession && activeSession.projectId === activeProjectId) return activeSession;
    const session = { ...createSession(activeProjectId), ...(agentDraft ? { agent: agentDraft } : {}) };
    setActiveSessionId(session.id);
    updateSession(session);
    return session;
  }, [activeProjectId, activeSession, agentDraft, updateSession]);

  const showWork = useCallback((tab: WorkTab) => {
    setWorkTab(tab);
    setRightVisible(true);
    setDrawerOpen(false);
  }, []);
  const showFiles = useCallback(() => {
    setOpenedCount((count) => count + 1);
    showWork('files');
  }, [showWork]);
  const toggleSessions = useCallback(() => (drawer ? setDrawerOpen((open) => !open) : setLeftVisible((open) => !open)), [drawer]);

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
    onFileOpened: showFiles,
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
    thinking: effort !== 'off',
    effort,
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
    settleReviews: patchReview.settleReviews,
    refreshGitStatus,
    request,
  });
  const { reattachedSessionIds, reattachInFlightSessions } = agentRun;
  const sessionReattached = !!activeSession && reattachedSessionIds.includes(activeSession.id);
  // A reattached run is live on the server even though this tab did not start it.
  const agentRunning = agentRun.agentRunning;

  // Page load: a reload no longer cancels a run server-side, so follow any run a restored session still
  // claims is in flight (once per session; see useAgentRun.reattachInFlightSessions).
  const sessionsHydrated = sessionStore.hydrated;
  useEffect(() => {
    if (sessionsHydrated) reattachInFlightSessions();
  }, [sessionsHydrated, reattachInFlightSessions]);

  // ---- split view ---------------------------------------------------------------------------------
  // The split follows the conversation on screen. A conversation that was deleted or archived closes its pane with no message,
  // and the other pane becomes the one on screen. A conversation chosen elsewhere takes the active pane's place, and one that is
  // already in a pane is focused rather than shown twice.
  useEffect(() => {
    if (!sessionsHydrated) return;
    const live = new Set(sessions.filter((session) => !session.archived).map((session) => session.id));
    const next = followScreen(split, activeSessionId, live);
    const kept = next.split;
    if (!splitProjectSynced.current) {
      splitProjectSynced.current = true;
      // Restored from before a reload: the active pane's project comes back with it, so its files and branch do too.
      const restored = sessions.find((session) => session.id === activeSessionIdOf(kept));
      if (restored?.projectId && restored.projectId !== activeProjectId) setActiveProjectId(restored.projectId);
    }
    if (next.split !== split) setSplit(next.split);
    if (next.activeSessionId !== activeSessionId) setActiveSessionId(next.activeSessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId, split, sessions, sessionsHydrated]);

  // Each folder remembers the conversation open in it.
  const activeSessionKey = activeSession?.id ?? null;
  useEffect(() => {
    if (activeSessionKey && activeProjectId) rememberConversation(activeProjectId, activeSessionKey, browserStore());
  }, [activeSessionKey, activeProjectId]);


  // ---- preferences + hydration ------------------------------------------------------------------

  useEffect(() => {
    if (!activeSession || activeSession.mode === 'fresh-start') return;
    setAgentMode(normalizeCodeSpaceAgentMode(activeSession.mode));
  }, [activeSession]);

  // Nothing is saved until the saved preferences are read. Saving on mount wrote the defaults over them, and React's
  // development double-run of effects then read those defaults back: a reload reset widths, mode and word wrap.
  const [preferencesRead, setPreferencesRead] = useState(false);
  // The split is saved once the saved preferences are read, so the restore above is never overwritten by the empty first state.
  useEffect(() => {
    if (!preferencesRead) return;
    writeSplit(split);
  }, [split, preferencesRead]);

  useEffect(() => {
    const preferences = readCodeSpacePreferences();
    setPreferencesRead(true);
    setActiveProjectId(preferences.activeProjectId ?? null);
    setActiveSessionId(preferences.activeSessionId ?? null);
    const restoredSplit = readSplit();
    setSplit(restoredSplit);
    if (restoredSplit) setActiveSessionId(restoredSplit.slots[restoredSplit.active]);
    setAgentMode(normalizeCodeSpaceAgentMode(preferences.agentMode));
    setEffortLevel(effortFromSavedThinking(preferences.thinking, preferences.effort) ?? 'off');
    setLeftVisible(preferences.leftSidebarVisible ?? true);
    // A phone opens on the conversation, never on the page behind it.
    setRightVisible(window.innerWidth < 768 || preferences.rightSidebarVisible === false ? false : null);
    setWorkTab(preferences.workTab ?? 'changes');
    setLeftWidth(preferences.leftWidth ?? SESSIONS_WIDTH.usual);
    setRightWidth(preferences.rightWidth ?? WORK_WIDTH.usual);
    setBottomActiveTab(preferences.bottomActiveTab ?? 'terminal');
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

  // Opening a folder returns to the conversation left open there, or the newest one, rather than an empty start screen.
  // It runs once per folder, so a conversation the person starts afterwards is not undone.
  const settledFolder = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionsHydrated || !preferencesRead) return;
    if (!activeProjectId) {
      settledFolder.current = null;
      return;
    }
    if (settledFolder.current === activeProjectId) return;
    settledFolder.current = activeProjectId;
    if (activeSessionKey && sessions.some((session) => session.id === activeSessionKey && session.projectId === activeProjectId)) return;
    setActiveSessionId(lastConversationOf(activeProjectId, sessions, browserStore()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId, sessionsHydrated, preferencesRead]);

  const changeCount = useMemo(() => fileChanges(pendingDiffs, agentChangesets).length, [pendingDiffs, agentChangesets]);
  const rightVisible = rightChoice ?? (!narrow && (changeCount > 0 || activeTab !== null));

  useEffect(() => {
    if (!preferencesRead) return;
    writeCodeSpacePreferences({
      activeProjectId,
      activeSessionId,
      activeTabId,
      agentMode,
      executionPolicy,
      leftSidebarVisible: leftVisible,
      rightSidebarVisible: rightChoice ?? undefined,
      leftWidth,
      rightWidth,
      workTab,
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
    workTab,
    bottomActiveTab,
    codeSpaceInstruction,
    leftVisible,
    leftWidth,
    minimapEnabled,
    revealHidden,
    rightChoice,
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

  // Renames in place (double-click, F2, or the menu on the row or header). Enter or leaving the field saves; Escape cancels.
  const renameSession = useCallback((session: CodeSpaceAgentSession) => setRenamingId(session.id), []);

  const finishRename = useCallback((session: CodeSpaceAgentSession, title: string | null) => {
    setRenamingId(null);
    const nextTitle = title?.trim() ?? '';
    if (!nextTitle || nextTitle === session.title) return;
    // Only the title: the conversation may have gone on while the field was open.
    patchSession(session.id, (current) => ({ ...current, title: nextTitle }));
    void changeConversationList({ action: 'rename', sessionId: session.id, title: nextTitle }).then(lookAgain, (err: Error) => setError(err.message));
  }, [lookAgain, patchSession]);

  /** Takes conversations off the server's list. The page's own copies follow only when that worked, or they would come back with the next look. */
  const removeFromList = useCallback(
    async (sessionIds: string[]): Promise<boolean> => {
      try {
        await changeConversationList({ action: 'remove', sessionIds });
        await lookAgain();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    [lookAgain],
  );
  const renameState = async (state: ConversationState) => {
    const title = await openPromptDialog({ title: 'Rename conversation', label: 'Name', defaultValue: state.title, confirmLabel: 'Rename', selectOnOpen: true });
    if (!title?.trim() || title.trim() === state.title) return;
    await changeConversationList({ action: 'rename', sessionId: state.sessionId, title: title.trim() }).then(lookAgain, (err: Error) => setError(err.message));
  };

  // Root Cause vs Logic: the previous implementation called `window.confirm` inline, which
  // forced `SessionListSection` to shadow `window.confirm` to avoid a double prompt. The panel
  // now owns the confirmation; this performs the destructive work only.
  const removeSessionRecord = useCallback(
    async (session: CodeSpaceAgentSession) => {
      if (!(await removeFromList([session.id]))) return;
      const remaining = await sessionStore.removeSession(session.id);
      // In a split, the other pane takes the place (see the split effect); no other conversation is put on screen here.
      if (!slotOf(split, session.id)) setActiveSessionId((activeId) => (activeId === session.id ? (remaining[0]?.id ?? null) : activeId));
    },
    [removeFromList, sessionStore, split],
  );

  // Edit-prompt rewind (see performEditPromptRewind): the chat is only cut back when the file restore worked.
  const handleEditPrompt = useCallback(
    async (messageId: string) => {
      const session = activeSession;
      if (!session || agentRunning) return;
      const result = await performEditPromptRewind({
        session,
        messageId,
        rewind: (ordinal) => rewindOnServer(session.id, ordinal),
        restoreCheckpoint: agentRun.restoreRunCheckpoint,
        getLatest: (sessionId) => sessionStore.sessionsRef.current.find((item) => item.id === sessionId),
      });
      if (result.status === 'failed') {
        setError(result.error);
        return;
      }
      if (result.status !== 'rewound') return;
      if (result.notice) setError(result.notice);
      updateSession(result.session);
      setPendingDiffs([]);
      setAgentChangesets([]);
      setDiffConfirmation(null);
      setPromptDraft(result.draft);
      setPromptDraftSession(session.id);
      setPromptDraftVersion((version) => version + 1);
      if (activeProject) void refreshGitStatus(activeProject);
    },
    [activeProject, activeSession, agentRun, agentRunning, refreshGitStatus, sessionStore, setAgentChangesets, setDiffConfirmation, setPendingDiffs, updateSession],
  );

  // Branch from here: a new conversation with the messages up to the chosen one, and the agent's saved memory cut
  // at the same point. Project files are not touched and the original conversation is left as it was.
  const handleBranchFromMessage = useCallback(
    async (messageId: string, from: CodeSpaceAgentSession | null = activeSession, name?: string) => {
      const original = from ? sessionStore.sessionsRef.current.find((item) => item.id === from.id) ?? from : null;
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
      const title = name?.trim();
      if (title) branch.title = title;
      sessionStore.updateSession(branch);
      if (title) void changeConversationList({ action: 'rename', sessionId: branch.id, title }).then(lookAgain, (err: Error) => setError(err.message));
      if (branch.projectId) setActiveProjectId(branch.projectId);
      setActiveSessionId(branch.id);
    },
    [activeSession, lookAgain, sessionStore, setActiveProjectId, setActiveSessionId],
  );
  const forkSession = (session: CodeSpaceAgentSession) => {
    const from = [...session.messages].reverse().find((message) => message.role === 'assistant' && planBranch(session, message.id).ok);
    if (!from) return setError('There is no finished reply to fork from yet.');
    setDrawerOpen(false);
    void handleBranchFromMessage(from.id, session);
  };
  /** The server moves the agent's memory first; only then does the page follow, so the two never disagree. */
  const moveConversation = async (sessionId: string, project: CodeSpaceProject) => {
    if (!project.rootPath) return;
    try {
      await changeConversationList({ action: 'place', sessionId, root: project.rootPath });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    patchSession(sessionId, (current) => ({ ...current, projectId: project.id, agentChangesets: [], filesChanged: [] }));
    if (sessionId === activeSessionId) setActiveProjectId(project.id);
    await lookAgain();
  };

  const handleAgentModeChange = useCallback(
    (nextMode: CodeSpaceAgentMode) => {
      setAgentMode(nextMode);
      if (!activeSession) return;
      patchSession(activeSession.id, (session) => ({ ...session, mode: nextMode, updatedAt: Date.now() }));
    },
    [activeSession, patchSession],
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
      onCompareModels: () => window.location.assign('/runs#comparisons'),
      onImportSetup: () => setImportSetupOpen(true),
      onOpenFile: (filePath) => {
        if (activeProject) void editor.openFile(activeProject, filePath);
      },
    }),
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
    // Each key is looked up in the shared list (lib/code-space/client/shortcuts.ts), which the shortcuts sheet also reads.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (matchesShortcut('close-overlays', event)) {
        setModalOpen(false);
        setDrawerOpen(false);
      } else if (matchesShortcut('toggle-conversations', event)) {
        event.preventDefault();
        toggleSessions();
      } else if (matchesShortcut('toggle-changes', event)) {
        event.preventDefault();
        setRightVisible(!rightVisible);
      } else if (matchesShortcut('save-file', event)) {
        event.preventDefault();
        void saveActiveFile();
      } else if (matchesShortcut('toggle-terminal', event)) {
        event.preventDefault();
        setBottomActiveTab('terminal');
        showWork('terminal');
      } else if (matchesShortcut('toggle-tasks', event)) {
        event.preventDefault();
        if (rightVisible && workTab === 'tasks') setRightVisible(false);
        else showWork('tasks');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [rightVisible, saveActiveFile, showWork, toggleSessions, workTab]);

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

  const openConversation = (session: CodeSpaceAgentSession) => {
    // A conversation belongs to its project, so its files and branch come along.
    if (session.projectId && session.projectId !== activeProjectId) setActiveProjectId(session.projectId);
    setActiveSessionId(session.id);
    setDrawerOpen(false);
  };
  // ---- split view actions ----------------------------------------------------------------------
  const paneTitle = (sessionId: string | null) => sessions.find((session) => session.id === sessionId)?.title || 'New chat';
  /** Makes a pane the conversation on screen. Its project comes with it, so its files and branch do too. */
  const activatePane = (slot: SplitSlot) => {
    const id = split?.slots[slot];
    if (!id) return;
    const session = sessions.find((item) => item.id === id);
    if (session?.projectId && session.projectId !== activeProjectId) setActiveProjectId(session.projectId);
    setSplit((current) => activate(current, slot));
    setActiveSessionId(id);
  };
  /** Shows a conversation beside the one in view. One already showing is focused. */
  const openBesideSession = (sessionId: string, side: DropSide = 'right') => {
    const session = sessions.find((item) => item.id === sessionId);
    if (!session) return;
    if (session.projectId && session.projectId !== activeProjectId) setActiveProjectId(session.projectId);
    setSplit((current) => openBesideOn(current, sessionId, activeSessionId, side));
    setActiveSessionId(sessionId);
    setDrawerOpen(false);
  };
  /** A new conversation in the same project, beside the one in view. */
  const newConversationBeside = () => {
    if (!activeProjectId) return;
    const session = createSession(activeProjectId);
    updateSession(session);
    setSplit((current) => openBeside(current, session.id, activeSessionId));
    setActiveSessionId(session.id);
  };
  /** Closes one pane. The other stays as it was; closing the active pane makes the other one the conversation on screen. */
  const closeSplitPane = (slot: SplitSlot) => {
    const next = closePane(split, slot);
    setSplit(next);
    const id = activeSessionIdOf(next);
    if (!id) return;
    const session = sessions.find((item) => item.id === id);
    if (session?.projectId && session.projectId !== activeProjectId) setActiveProjectId(session.projectId);
    setActiveSessionId(id);
  };
  /** A conversation started from a phone, a schedule or another run: it is brought in here and its run is followed from the start. */
  const openFromElsewhere = async (state: ConversationState) => {
    if (state.folderGone) {
      setDrawerOpen(false);
      setError(`The folder of “${state.projectName}” is not there any more: ${state.projectRoot}. Put it back to open this conversation. What the run did is still under Runs.`);
      return;
    }
    let project = projects.find((item) => item.rootPath === state.projectRoot);
    if (!project) {
      project = createCodeSpaceProject({ name: state.projectName, sourceType: 'local', rootPath: state.projectRoot, source: { sourceType: 'local', repoPath: state.projectRoot, authMode: 'none' } });
      await projectActions.addProject(project);
    }
    // The turns before the latest one are in the agent's saved thread, not in this page's run: they are added so the conversation is whole.
    // The page sorts by time, so each is a moment after the one before it and all are before the run.
    const earlier = await fetch(`/api/code-space/sessions/${encodeURIComponent(state.sessionId)}/earlier`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: state.projectRoot, latest: state.request }), signal: AbortSignal.timeout(5_000) })
      .then((answer) => (answer.ok ? answer.json() as Promise<{ turns?: Array<{ role: 'user' | 'assistant'; content: string }> }> : null))
      .then((body) => body?.turns ?? [], () => []);
    const fromElsewhere = sessionFromElsewhere(state, project.id);
    updateSession({ ...fromElsewhere, messages: [...earlier.map((turn, index) => ({ id: `earlier-${state.sessionId}-${index}`, role: turn.role, content: turn.content, createdAt: state.startedAt - earlier.length + index })), ...fromElsewhere.messages] });
    setActiveProjectId(project.id);
    setActiveSessionId(state.sessionId);
    setDrawerOpen(false);
    agentRun.reattachInFlightSessions();
  };
  const openById = (sessionId: string) => {
    const known = sessions.find((session) => session.id === sessionId);
    const elsewhere = conversationStates.find((state) => state.sessionId === sessionId);
    if (known) {
      // Another agent took it over on the phone since: the next message goes to that one, as the header says.
      if (elsewhere && elsewhere.updatedAt > known.updatedAt && elsewhere.agent !== known.agent?.id) patchSession(known.id, (current) => ({ ...current, agent: elsewhere.agent ? { id: elsewhere.agent } : undefined }));
      openConversation(known);
    }
    else if (elsewhere) void openFromElsewhere(elsewhere);
  };
  // The link to one conversation (/code?session=), from the first page. It is followed once, when the list that holds it has arrived.
  const sessionLinkHandled = useRef(false);
  const followSessionLink = useEffectEvent(() => {
    if (sessionLinkHandled.current || !preferencesRead) return;
    const id = new URLSearchParams(window.location.search).get('session');
    const there = sessions.some((session) => session.id === id) || conversationStates.some((state) => state.sessionId === id);
    if (id && !there && !conversationStates.length) return;
    sessionLinkHandled.current = true;
    if (!id) return;
    if (there) openById(id);
    else setError('That conversation is not in the list any more. What its run did is still under Runs.');
    window.history.replaceState(window.history.state, '', window.location.pathname);
  });
  useEffect(() => followSessionLink(), [preferencesRead, sessions, conversationStates]);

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
  const projectPaths = useMemo(() => (mentionIndexHook.index?.entries ?? []).filter((entry) => entry.type === 'file').map((entry) => entry.relativePath), [mentionIndexHook.index]);
  const visibleKnowledgeGraph = activeProjectKnowledgeGraph ?? activeSession?.knowledgeGraph ?? null;

  const runningIds = useMemo(() => new Set(agentRun.runningSessionIds), [agentRun.runningSessionIds]);
  // The open conversation counts as read, also what it says while it is open.
  const seenId = activeSession?.id;
  const seenUpdate = activeSession?.updatedAt;
  useEffect(() => {
    if (seenId) patchSession(seenId, (current) => ((current.seenAt ?? 0) >= current.updatedAt ? current : { ...current, seenAt: Date.now() }));
  }, [seenId, seenUpdate, patchSession]);

  const tasks = useTasks(activeSession?.id, activeSession?.runCursor?.runId, agentRunning);
  // The live view opens itself the first time a run has something on screen. Closed again, it stays closed for that run.
  const screenRunId = activeSession?.runCursor?.runId;
  const onScreen = agentRunning && Boolean(screenRunId) && (activeSession?.runFeed ?? []).some((entry) => entry.id === `${SCREEN_ENTRY}${screenRunId}`);
  const screenOpenedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!onScreen || narrow || screenOpenedFor.current === screenRunId) return;
    screenOpenedFor.current = screenRunId;
    showWork('screen');
  }, [onScreen, narrow, screenRunId, showWork]);
  useEffect(() => {
    const show = () => showWork('screen');
    window.addEventListener('codoptic:show-screen', show);
    return () => window.removeEventListener('codoptic:show-screen', show);
  }, [showWork]);
  const showLeft = leftVisible && !drawer;
  const panels = fitPanelWidths(viewportWidth, leftWidth, rightWidth, showLeft, rightVisible);
  // A phone, or a window too narrow for two conversations, shows one panel. The split is kept and comes back when there is room.
  const splitShown = narrow ? null : split;
  const showConversation = !rightVisible || (!narrow && !workExpanded);
  const errorBanner = error ? (
          <p role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-danger/50 bg-danger/10 py-1 pl-4 pr-2 text-[13px] text-danger">
            <span className="min-w-0 flex-1 break-words">{error}</span>
            {editor.saveConflict ? (
              <span className="flex shrink-0 items-center gap-2">
                <Button onClick={() => void editor.resolveSaveConflict('keep')}>Keep mine and save</Button>
                <Button onClick={() => void editor.resolveSaveConflict('reload')}>Reload from disk</Button>
              </span>
            ) : null}
            <IconButton icon={X} label="Dismiss" size="sm" onClick={() => setError(null)} />
          </p>
  ) : null;
  const newConversation = (projectId = activeProjectId) => {
    if (!projectId) return;
    if (projectId !== activeProjectId) setActiveProjectId(projectId);
    const session = createSession(projectId);
    updateSession(session);
    setActiveSessionId(session.id);
    setDrawerOpen(false);
  };
  // Once the handed-over project is open, its conversation starts and the request goes into the message box, unsent.
  useEffect(() => {
    if (!handedOver || !activeProject || activeProject.rootPath !== handedOver.path) return;
    if (activeSession?.projectId === activeProject.id) {
      setPromptDraft(handedOver.request);
      setPromptDraftSession(activeSession.id);
      setPromptDraftVersion((version) => version + 1);
      setHandedOver(null);
    } else {
      newConversation(activeProject.id);
    }
    // newConversation only reads the project it is given; the effect follows the project and its conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handedOver, activeProject, activeSession]);
  /** The files on disk changed underneath the page: list the folders again and read the open files again. */
  const afterBranchSwitch = async () => {
    if (!activeProject) return;
    void refreshGitStatus(activeProject);
    // A closed folder is read again when it is opened, and one that this branch does not have is not asked for.
    setExpanded({});
    void loadTree(activeProject, '');
    await editor.reloadCleanTabs(activeProject);
  };
  /** The agent changed files, some through commands the page is not told about: the open folders and files are read again, where they stand. */
  const openPanelDialog = (which: 'rules' | 'servers') => {
    setPanelDialog({ which, at: Date.now() });
    // The dialog belongs to the conversation, which is out of view while the work panel is the whole page.
    if (rightVisible && (narrow || workExpanded)) { setWorkExpanded(false); if (narrow) setRightVisible(false); }
  };
  const readAgain = useEffectEvent(() => {
    if (!activeProject) return;
    void refreshGitStatus(activeProject);
    void loadTree(activeProject, '');
    for (const [key, open] of Object.entries(expanded)) if (open && key.startsWith(`${activeProject.id}:`)) void loadTree(activeProject, key.slice(activeProject.id.length + 1));
    void editor.reloadCleanTabs(activeProject);
  });
  const filesShown = rightVisible && workTab === 'files';
  // Any run in the split counts: switching which pane is active must not reload the files panel.
  const anyRunning = agentRun.runningSessionIds.length > 0;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !anyRunning) readAgain();
    wasRunning.current = anyRunning;
    if (!anyRunning || !filesShown) return;
    const timer = setInterval(() => readAgain(), 15_000);
    return () => clearInterval(timer);
  }, [anyRunning, filesShown]);
  /** Every conversation there is, for /resume: those of this page and those started from a phone, a schedule or another run. */
  const allConversations = () => {
    const names = new Map(projects.map((project) => [project.id, project.name]));
    const rows = new Map(conversationStates.map((state) => [state.sessionId, { id: state.sessionId, title: state.title, project: state.projectName, updatedAt: state.updatedAt }]));
    for (const session of sessions) rows.set(session.id, { id: session.id, title: session.title, project: names.get(session.projectId ?? '') ?? '', updatedAt: Math.max(session.updatedAt, rows.get(session.id)?.updatedAt ?? 0) });
    return [...rows.values()].filter((row) => row.id !== activeSession?.id).sort((a, b) => b.updatedAt - a.updatedAt);
  };
  // The phone drawer is a modal: focus moves into it, stays in it, and goes back to the control that opened it.
  const drawerRef = useRef<HTMLDivElement>(null);
  const drawerReturnRef = useRef<HTMLElement | null>(null);
  const drawerShown = drawer && drawerOpen;
  useEffect(() => {
    if (!drawerShown) return;
    drawerReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    drawerRef.current?.querySelector<HTMLElement>('button:not([disabled]), [href], input:not([disabled])')?.focus();
    const returnTo = drawerReturnRef.current;
    return () => {
      if (returnTo?.isConnected) returnTo.focus();
    };
  }, [drawerShown]);

  const sidebar = (width: number | string) => (
    <SessionSidebar
      width={width}
      projects={projects}
      activeProject={activeProject}
      sessions={sessions}
      states={conversationStates}
      activeSessionId={activeSessionId}
      runningSessionIds={runningIds}
      onSelectProject={setActiveProjectId}
      onOpenFolder={folderBrowser.openBrowser}
      onCloneRepository={() => void projectActions.promptToCloneGithub()}
      onFreshStart={() => setModalOpen(true)}
      onRenameProject={(project) => void projectActions.promptProjectRename(project)}
      onRemoveProject={projectActions.setProjectToDelete}
      onNewSession={newConversation}
      onSelectSession={openConversation}
      onOpenBeside={narrow ? undefined : (session) => openBesideSession(session.id)}
      onOpenState={(state) => void openFromElsewhere(state)}
      onChangeSession={(session, change) => {
        patchSession(session.id, (current) => ({ ...current, ...change }));
        if (change.pinned !== undefined || change.archived !== undefined) void markConversation(session.id, change);
        if (change.archived && session.id === activeSessionId) setActiveSessionId(null);
      }}
      onForkSession={forkSession}
      onMoveConversation={(sessionId, project) => void moveConversation(sessionId, project)}
      onRenameSession={renameSession}
      renamingId={renamingId}
      onFinishRename={finishRename}
      onDeleteSession={removeSessionRecord}
      onMarkState={(state, change) => void markConversation(state.sessionId, change)}
      onRenameState={(state) => void renameState(state)}
      onRemoveStates={(ids) => void removeFromList(ids)}
      onRenameFolder={(root, name) => void projectActions.promptProjectRename(createCodeSpaceProject({ name, sourceType: 'local', rootPath: root }), false)}
      onClose={() => (drawer ? setDrawerOpen(false) : setLeftVisible(false))}
    />
  );

  // One conversation's panel. The active pane gets the workspace's live state; any other pane gets its own conversation's approvals and run.
  // A send from a pane that is not active waits for that pane, then goes out from it: it never goes out from the wrong conversation.
  const deferredSend = useRef<{ slot: SplitSlot; run: () => void } | null>(null);
  useEffect(() => {
    const pending = deferredSend.current;
    if (!pending || !split || split.active !== pending.slot) return;
    deferredSend.current = null;
    pending.run();
  }, [split]);

  const renderAgentPanel = (paneSession: CodeSpaceAgentSession | null, paneActive: boolean, slot: SplitSlot | null) => {
  // The project this panel shows: its own project's bar, mentions, commands and knowledge, never the active pane's by accident.
  const paneProject = paneActive ? activeProject : projects.find((project) => project.id === paneSession?.projectId) ?? null;
  const borrowed = !paneActive && !!paneProject && paneProject.rootPath !== activeProject?.rootPath;
  return (
    <AgentPanel
          session={paneSession}
          onStartConversation={() => ensureSession().id}
          onDropConversation={(id) => {
            // Only an empty conversation goes: one that has a message is a conversation the person kept.
            const made = sessions.find((session) => session.id === id);
            if (made && made.messages.length === 0) void sessionStore.removeSession(id);
          }}
          paneActive={paneActive}
          onOpenBeside={narrow ? undefined : (sessionId) => (sessionId ? openBesideSession(sessionId) : newConversationBeside())}
          loading={!sessionsHydrated}
          pendingApprovals={paneActive ? agentRun.pendingApprovals : agentRun.approvalsFor(paneSession?.id)}
          onApprovalResolved={(toolCallId) => agentRun.setPendingApprovals((current) => current.filter((item) => item.toolCallId !== toolCallId))}
          sessions={sessions.filter((session) => !session.projectId || session.projectId === (paneProject?.id ?? activeProjectId))}
          projectKnowledgeGraph={borrowed ? null : activeProjectKnowledgeGraph}
          activeProjectName={paneProject?.name}
          projectRootPath={paneProject?.rootPath ?? undefined}
          startFolders={startFolders}
          onOpenStartFolder={(path) => void folderBrowser.openRecent(path)}
          projectBar={{ projects, activeProject: paneProject, onSelectProject: paneActive ? setActiveProjectId : () => undefined, onOpenFolder: folderBrowser.openBrowser, onBranchSwitched: () => void afterBranchSwitch(), ownCopy: activeProject?.git ? { on: ownCopyOn, onChange: setOwnCopy, from: copyFrom, onFromChange: setCopyFromDraft } : undefined }}
          isRunning={paneActive ? agentRunning : agentRun.isRunningFor(paneSession?.id)}
          reattached={paneActive ? sessionReattached : !!paneSession && agentRun.reattachedSessionIds.includes(paneSession.id)}
          reconnecting={paneActive && agentRun.connection?.kind === 'reconnecting' ? { attempt: agentRun.connection.attempt, max: agentRun.connection.maxAttempts } : null}
          toolBudget={paneSession?.toolBudget ?? 50}
          pendingDiffs={paneActive ? pendingDiffs : (paneSession?.pendingPanelDiffs ?? []).map(fromSessionPendingDiff)}
          appliedDiffs={paneActive ? agentChangesets : []}
          providerSummary={`${provider.provider}/${
            providerUsesCustomModel(provider.provider) ? provider.customModel ?? provider.model : provider.model
          }`}
          agentMode={paneActive || !paneSession ? agentMode : normalizeCodeSpaceAgentMode(paneSession.mode)}
          executionPolicy={executionPolicy}
          effort={effort}
          effortChoices={effortOffered}
          effortOffLabel={effortOffLabel}
          onEffortChange={changeEffort}
          onThinkingChange={changeThinking}
          onExecutionPolicyChange={setExecutionPolicy}
          agent={paneActive ? agentOn : paneSession?.agent}
          onAgentChange={setAgent}
          onOpenModelConfig={() => setProviderConfigOpen(true)}
          onGenerateDiagram={routeToSystemDiagram}
          onAgentModeChange={handleAgentModeChange}
          canGenerateDiagram={!!activeProject}
          diffConfirmation={paneActive ? diffConfirmation : paneSession?.diffConfirmation ?? null}
          onDiffDecision={(decision) => void agentRun.handleDiffDecision(decision)}
          onShowSessions={showLeft ? undefined : toggleSessions}
          onShowWork={rightVisible ? undefined : () => setRightVisible(true)}
          onShowChanges={() => showWork('changes')}
          onShowTasks={() => showWork('tasks')}
          onShowDetails={() => showWork('details')}
          onNewSession={() => newConversation()}
          onNavigate={(path) => router.push(path)}
          conversations={allConversations}
          onOpenConversation={openById}
          taskCount={{ running: tasks.running.length, all: tasks.running.length + tasks.finished.length }}
          changeCount={paneActive ? changeCount : fileChanges((paneSession?.pendingPanelDiffs ?? []).map(fromSessionPendingDiff), paneSession?.agentChangesets ?? []).length}
          onOpenPlanFile={editor.openPlanFile}
          onOpenMissionFile={(path) => { if (activeProject) void editor.openFile(activeProject, path); }}
          onOpenKnowledgeGraph={() => setKnowledgeGraphModalOpen(true)}
          onSelectSession={(sessionId) => setActiveSessionId(sessionId)}
          onRenameSession={renameSession}
          renamingId={renamingId}
          onFinishRename={finishRename}
          onSubmitPrompt={(text, attachments, options) => {
            if (paneActive) return agentRun.handleRunAgent(text, attachments, options);
            // Not the active pane: make it active, and send from it once it is.
            if (slot) deferredSend.current = { slot, run: () => void agentRun.handleRunAgent(text, attachments, options) };
            if (slot) activatePane(slot);
          }}
          onSteer={agentRun.handleSteer}
          onEditQueued={agentRun.handleEditQueued}
          onRemoveQueued={agentRun.handleRemoveQueued}
          onClarifyingAnswersChange={handleClarifyingAnswersChange}
          onEditPrompt={(messageId) => void handleEditPrompt(messageId)}
          onRetryNotSent={(messageId) => {
            // The earlier copy is taken out first, so the retry is the only copy the agent receives.
            const retried = paneSession ?? activeSession;
            const message = retried?.messages.find((item) => item.id === messageId && item.metadata?.notSent);
            if (!retried || !message) return;
            patchSession(retried.id, (current) => ({ ...current, messages: current.messages.filter((item) => item.id !== messageId), updatedAt: Date.now() }));
            // Sent again with what was sent first: the files, pictures, mentions and options, and the same Idempotency-Key.
            const retry = message.metadata?.retry;
            type Send = Parameters<typeof agentRun.handleRunAgent>;
            void agentRun.handleRunAgent(message.content, (retry?.mentions ?? []) as Send[1], (retry?.options ?? {}) as Send[2]);
          }}
          onBranchFromMessage={(messageId, name) => void handleBranchFromMessage(messageId, activeSession, name)}
          onRateReply={(messageId, feedback) => {
            const rated = paneSession ?? activeSession;
            if (!rated) return;
            sessionStore.updateSessionMessage(rated.id, messageId, (message) => ({ ...message, metadata: { ...message.metadata, feedback: feedback ?? undefined } }));
          }}
          onCancelRun={() => { if (paneActive) void agentRun.handleCancelRun(); else if (slot) activatePane(slot); }}
          onReconnect={() => (activeSession ? agentRun.reconnectSession(activeSession.id) : undefined)}
          onAcceptDiff={(diffId) => void patchReview.acceptAllPendingHunks(diffId)}
          onRejectDiff={patchReview.rejectAllPendingHunks}
          onOpenDiffFile={openDiffFile}
          mentionIndex={borrowed ? otherMentionIndex.index : mentionIndexHook.index}
          indexStatus={borrowed ? otherMentionIndex.status : mentionIndexHook.status}
          indexError={borrowed ? otherMentionIndex.error : mentionIndexHook.error}
          openFiles={paneActive ? tabs.map((tab) => tab.path).filter(Boolean) : []}
          currentEditorFilePath={paneActive ? activeTab?.path : undefined}
          filePaths={borrowed ? [] : flatFilePaths}
          draftPrompt={paneSession && promptDraftSession === paneSession.id ? promptDraft : undefined}
          draftPromptVersion={promptDraftVersion}
          onDraftApplied={() => setPromptDraftSession(null)}
          openDialog={paneActive ? panelDialog : null}
        />
  );
  };

  return (
    <main className="code-space-workbench relative flex min-h-0 flex-1 overflow-hidden bg-ink-950 text-ink-200">
      {showLeft && sidebar(panels.left)}
      {showLeft && <ResizeHandle label="Width of the conversation list" grows="right" width={panels.left} {...SESSIONS_WIDTH} onChange={setLeftWidth} />}
      {drawer && drawerOpen && (
        <div
          ref={drawerRef}
          role="dialog"
          aria-modal="true"
          aria-label="Conversations"
          onKeyDown={(event) => {
            // shortcut-exempt: this drawer's own close key, read only while the drawer has focus
            if (event.key === 'Escape') setDrawerOpen(false);
          }}
          className="absolute inset-0 z-40 flex bg-[rgb(8_9_14/0.6)]"
          onMouseDown={(event) => event.target === event.currentTarget && setDrawerOpen(false)}
        >
          <div className="flex min-h-0 border-r border-ink-700 shadow-2xl">{sidebar('min(320px, calc(100vw - 56px))')}</div>
        </div>
      )}

      <section
        aria-label="Conversation"
        inert={drawerShown || undefined}
        className={`relative min-w-0 flex-1 flex-col ${showConversation ? 'flex' : 'hidden'}`}
        onDragOver={(event) => {
          if (narrow || !Array.from(event.dataTransfer.types).includes(SESSION_DRAG_TYPE)) return;
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          const side = sideFor(event.clientX - rect.left, rect.width);
          if (side !== dropSide) setDropSide(side);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropSide(null);
        }}
        onDrop={(event) => {
          const sessionId = event.dataTransfer.getData(SESSION_DRAG_TYPE);
          const rect = event.currentTarget.getBoundingClientRect();
          setDropSide(null);
          if (narrow || !sessionId) return;
          event.preventDefault();
          openBesideSession(sessionId, sideFor(event.clientX - rect.left, rect.width));
        }}
      >
        {dropSide && (
          <div aria-hidden="true" data-testid="drop-target" className={`pointer-events-none absolute inset-y-2 z-30 flex w-1/2 items-center justify-center rounded-lg border-2 border-dashed border-accent bg-accent/10 text-sm font-medium text-ink-100 ${dropSide === 'left' ? 'left-2' : 'right-2'}`}>
            Open beside on the {dropSide}
          </div>
        )}
        {errorBanner}
        <SplitConversations
          split={splitShown}
          fallbackSessionId={activeSession?.id ?? null}
          titles={{ a: paneTitle(splitShown?.slots.a ?? null), b: paneTitle(splitShown?.slots.b ?? null) }}
          renderPane={(slot, sessionId, paneActive) => renderAgentPanel(paneActive ? activeSession : sessions.find((item) => item.id === sessionId) ?? null, paneActive, slot)}
          onActivate={activatePane}
          onClose={closeSplitPane}
          onRatio={(ratio) => setSplit((current) => (current ? { ...current, ratio } : current))}
        />
      </section>

      {rightVisible && !narrow && !workExpanded && <ResizeHandle label="Width of the work panel" grows="left" width={panels.right} {...WORK_WIDTH} onChange={setRightWidth} />}
      <aside aria-label="Work" inert={drawerShown || undefined} className={`min-h-0 min-w-0 flex-col ${rightVisible ? 'flex' : 'hidden'} ${narrow || workExpanded ? 'flex-1' : 'shrink-0'}`} style={narrow || workExpanded ? undefined : { width: panels.right }}>
        {/* Where the work panel is the whole page, a fault says so here. */}
        {!showConversation && errorBanner}
        <WorkPanel
          tab={workTab}
          onTab={setWorkTab}
          changeCount={changeCount}
          taskCount={tasks.running.length}
          expanded={workExpanded}
          fullScreen={narrow}
          onExpand={() => setWorkExpanded(!workExpanded)}
          onClose={() => {
            setWorkExpanded(false);
            setRightVisible(false);
          }}
          hasOpenFile={Boolean(activeTab)}
          openedCount={openedCount}
          tasks={
            <TasksPane
              key={activeSession?.id ?? 'none'}
              tasks={tasks}
              onOpenConversation={openById}
            />
          }
          screen={<ScreenPane address={screenRunId ? `/api/code-space/runs/${encodeURIComponent(screenRunId)}/screen` : null} />}
          details={
            <DetailsPane
              project={activeProject}
              changeCount={changeCount}
              busy={agentRunning}
              onShowChanges={() => setWorkTab('changes')}
              onOpenFile={(path) => { if (activeProject) void editor.openFile(activeProject, path); }}
              onOpenRules={() => openPanelDialog('rules')}
              onOpenServers={() => openPanelDialog('servers')}
              onAsk={(text) => {
                setPromptDraft(text);
                setPromptDraftSession(activeSession?.id ?? null);
                setPromptDraftVersion((version) => version + 1);
                if (narrow) setRightVisible(false);
              }}
            />
          }
          changes={<ChangesPane pending={pendingDiffs} applied={agentChangesets} projectRoot={activeProject?.rootPath ?? undefined} projectName={activeProject?.name} onOpenFile={openDiffFile} onKeep={(id) => void patchReview.acceptAllPendingHunks(id)} onUndo={patchReview.rejectAllPendingHunks} />}
          tree={
            activeProject ? (
              <FileTree
                project={activeProject}
                activeTab={activeTab}
                expanded={expanded}
                setExpanded={setExpanded}
                treeChildren={treeChildren}
                loadingTree={loadingTree}
                loadTree={loadTree}
                openFile={editor.openFile}
                allPaths={projectPaths}
                revealHidden={revealHidden}
                setRevealHidden={setRevealHidden}
                createFile={() => void editor.createFile()}
                createFolder={() => void editor.createFolder()}
              />
            ) : (
              <p className="px-4 py-10 text-center text-[13px] text-ink-400">Open a project to see its files.</p>
            )
          }
          editor={
            <>
              <EditorTabStrip
                tabs={tabs}
                setTabs={setTabs}
                activeTab={activeTab}
                activeTabId={activeTabId}
                setActiveTabId={setActiveTabId}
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
              />
            </>
          }
          terminal={
            <BottomPanel
              activeSession={activeSession}
              bottomActiveTab={bottomActiveTab}
              error={error}
              onTabChange={setBottomActiveTab}
              projectName={activeProject?.name ?? 'No project'}
              projectRoot={activeProject?.rootPath ?? undefined}
            />
          }
        />
      </aside>

      {knowledgeGraphModalOpen && visibleKnowledgeGraph && (
        <KnowledgeGraphDialog graph={visibleKnowledgeGraph} onClose={() => setKnowledgeGraphModalOpen(false)} />
      )}
      {shortcuts.open && <KeybindingsDialog onClose={shortcuts.hide} />}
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
          recentFolders={folderBrowser.recent}
          openRecentFolder={folderBrowser.openRecent}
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
