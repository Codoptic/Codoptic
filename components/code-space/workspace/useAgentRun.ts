'use client';

import type { EffortLevel } from '@/lib/agent/providers/effort';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { resolveApiKey, resolveModel, type ProviderSettings } from './runProvider';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceAgentSession, CodeSpaceEditorTab, CodeSpaceMessage, CodeSpaceProject } from '@/lib/code-space/core';
import { isFullAccessOn } from '@/lib/code-space/client/access';
import { changeConversationList } from '@/lib/code-space/client/conversationStates';
import { shouldAutoApplyCodeSpaceDiffs, type CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';
import type { SelectedMention } from '@/lib/code-space/mentions/types';
import { runtimeAttachmentFor } from '@/lib/code-space/mentions/diagramMentions';
import { readSavedDiagramRefs } from '@/lib/code-space/mentions/savedDiagrams';
import { nameSessionAsync } from '@/lib/code-space/sessionNaming';
import { extractBuildPlanPath, type CodeSpacePromptOptions } from '@/lib/code-space/planBuild';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';
import { appendCapped } from '@/lib/code-space/client/boundedBuffer';
import type { StreamConnectionState } from '@/lib/code-space/client/streamReconnect';
import { editQueuedMessageRequest, fetchAwayRuns, fetchGoal, removeQueuedMessageRequest, restoreCheckpointForRun, runStreamUrl, sendCancelRequest, sendSteerRequest, type RequestOutcome } from '@/lib/code-space/client/runRequests';
import { buildAgentRuntimeHistory } from '../agentRuntimeHistory';
import type { CodeSpacePendingDiff } from '../diffHunks';
import { handleValidationEvent, createRunEventState, type AgentEventDeps } from './agentEvents';
import { AGENT_STREAM_LABELS, INTERRUPTED_NOTICE, REATTACH_EMPTY_REPLAY_MS, VALIDATION_STREAM_LABELS, executeRunStream } from './agentRunExecutor';
import { applyRunInterrupted } from './agentEvents';
import { latestRunId, selectAwayRuns, selectLostGoalSessions, selectOrphanedInFlightSessions, selectReattachCandidates, withAwayRun } from './reattach';
import { fromSessionPendingDiff, nowId, readAgentErrorResponse, toSessionPendingDiff } from './helpers';
import { createRunLifecycle, type RunLifecycle } from './runLifecycle';
import { agentRequestField } from '../agentChoice';
import type { SessionStore } from './useSessionStore';
import type { WorkspaceRequest } from './useRequestScope';
import type { AgentChangeset, DiffConfirmationState, KnowledgeGraphSummary } from './types';

/** How often to ask for a goal's new run while the server is coming back. */
const GOAL_FOLLOW_MS = 10_000;
/** How often a page someone is looking at asks whether an answer from a phone or by email started a run. */
const AWAY_FOLLOW_MS = 15_000;


export interface UseAgentRunParams {
  activeProject: CodeSpaceProject | null;
  agentMode: CodeSpaceAgentMode;
  tabs: CodeSpaceEditorTab[];
  codeSpaceInstruction: string;
  provider: ProviderSettings;
  diffConfirmation: DiffConfirmationState | null;
  executionPolicyRef: { readonly current: CodeSpaceExecutionPolicy };
  /** Let the model think before each step. */
  thinking: boolean;
  /** How hard it thinks (effort.ts). Wins over `thinking` when set. */
  effort?: EffortLevel;
  sessionStore: Pick<SessionStore, 'sessionsRef' | 'updateSession' | 'patchSession' | 'appendSessionMessage' | 'updateSessionMessage' | 'upsertSessionToolCall'>;
  ensureSession: () => CodeSpaceAgentSession;
  /** All sessions (state), so a reattached run can be dropped when its session is deleted. */
  sessions: CodeSpaceAgentSession[];
  /** Session the user is looking at: Stop and steer target a reattached run through it. */
  activeSessionId: string | null;
  /** Other conversations on screen (the split view's second pane). Their streams stay open like the active one's. */
  shownSessionIds?: string[];
  getProject: (projectId: string | null) => CodeSpaceProject | null;
  setActiveSessionId: (id: string) => void;
  setPendingDiffs: Dispatch<SetStateAction<CodeSpacePendingDiff[]>>;
  setAgentChangesets: Dispatch<SetStateAction<AgentChangeset[]>>;
  setDiffConfirmation: (value: DiffConfirmationState | null) => void;
  setActiveProjectKnowledgeGraph: (graph: KnowledgeGraphSummary | null) => void;
  setAgentMode: (mode: CodeSpaceAgentMode) => void;
  applyPendingDiff: (diff: CodeSpacePendingDiff, options?: { removeOnFailure?: boolean }) => Promise<void>;
  /** Finishes files decided part by part and names the settled ones (usePatchReview). */
  settleReviews: (paths: readonly string[]) => Promise<string[]>;
  refreshGitStatus: (project: CodeSpaceProject) => Promise<void>;
  request: WorkspaceRequest;
}

interface ActiveRun {
  /** Null until the server says which run it is. */
  runId: string | null;
  lifecycle: RunLifecycle;
  abortCtrl: AbortController;
  sessionId: string;
  /** Holds the run's token while its stream may change the page. */
  token: { current: string | null };
  /** Its stream is closed for now to leave connections free. The run itself goes on, and is caught up with later. */
  parked: boolean;
  /** When its stream was last opened or closed. */
  since: number;
  /** A validation stream cannot be picked up again, so it is never parked. */
  resumable: boolean;
}

/**
 * Streams kept open at once. A browser opens six connections to one address, and the page needs some for the terminal, the live
 * screen, alerts and its own requests. Any number of runs may work; those above this are caught up with in turn.
 */
const MAX_STREAMS = 2;
const NO_APPROVALS: PendingToolApproval[] = [];
const CATCH_UP_MS = 10_000;

/**
 * Run lifecycle for the Code Space agent: start, validation decision, steer and cancel. The stream
 * transport (SSE parsing, reconnect) and per-event handling live in tested modules; this hook only
 * wires them to React state.
 */
export function useAgentRun(params: UseAgentRunParams) {
  const paramsRef = useRef(params);
  // Latest-params pattern: handlers read the freshest props without being re-created on every render.
  useLayoutEffect(() => {
    paramsRef.current = params;
  });

  // Every conversation has its own run: any number work at once, and none shows, steers or stops another's.
  const [runningSessionIds, setRunningSessionIds] = useState<string[]>([]);
  const [terminalStream, setTerminalStream] = useState('');
  const [approvals, setApprovals] = useState<Record<string, PendingToolApproval[]>>({});
  const [connections, setConnections] = useState<Record<string, StreamConnectionState | null>>({});
  const [joinedSessionIds, setJoinedSessionIds] = useState<string[]>([]);
  const runsRef = useRef(new Map<string, ActiveRun>());
  /** Sessions already handled this page load: reattach happens at most once per session. */
  const reattachAttemptedRef = useRef(new Set<string>());
  const stoppingRef = useRef(new WeakSet<ActiveRun>());
  const balanceRef = useRef<() => void>(() => undefined);

  const markRunning = useCallback((sessionId: string, running: boolean) => {
    setRunningSessionIds((current) => (current.includes(sessionId) === running ? current : running ? [...current, sessionId] : current.filter((id) => id !== sessionId)));
  }, []);

  /** Lets go of a run's stream without touching its conversation. */
  const letGo = (run: ActiveRun) => {
    run.token.current = null;
    run.lifecycle.clearWatchdog();
    run.abortCtrl.abort();
  };

  /** Opens the one slot a conversation has for its run. */
  const openRun = useCallback((sessionId: string, options: { runId?: string; buildPlanPath?: string | null; resumable?: boolean } = {}): ActiveRun => {
    const { sessionStore } = paramsRef.current;
    const previous = runsRef.current.get(sessionId);
    if (previous && !previous.parked) letGo(previous);
    const abortCtrl = new AbortController();
    const token = nowId('run');
    const owner = { current: token as string | null };
    const lifecycle = createRunLifecycle({
      token,
      sessionId,
      abortCtrl,
      refs: { token: owner, sessionId: { current: sessionId }, abort: { current: abortCtrl } },
      setAgentRunning: (running) => markRunning(sessionId, running),
      setConnection: (connection) => setConnections((current) => ({ ...current, [sessionId]: connection })),
      patchSession: sessionStore.patchSession,
      appendSessionMessage: sessionStore.appendSessionMessage,
      buildPlanPath: options.buildPlanPath,
    });
    const run: ActiveRun = { runId: options.runId ?? null, lifecycle, abortCtrl, sessionId, token: owner, parked: false, since: Date.now(), resumable: options.resumable ?? true };
    runsRef.current.set(sessionId, run);
    markRunning(sessionId, true);
    setConnections((current) => ({ ...current, [sessionId]: null }));
    return run;
  }, [markRunning]);

  const buildEventDeps = useCallback(
    (args: { sessionId: string; userMessageId?: string; buildPlanPath: string | null; project: CodeSpaceProject | null; run: ActiveRun }): AgentEventDeps => {
      const { sessionStore } = paramsRef.current;
      const { sessionId, run } = args;
      // What a run in another conversation proposes waits in that conversation, never in the one on screen.
      const shown = () => paramsRef.current.activeSessionId === sessionId;
      const next = <T,>(update: SetStateAction<T>, current: T): T => (typeof update === 'function' ? (update as (value: T) => T)(current) : update);
      const setPendingDiffs: AgentEventDeps['setPendingDiffs'] = (update) => {
        if (shown()) return paramsRef.current.setPendingDiffs(update);
        sessionStore.patchSession(sessionId, (current) => ({ ...current, pendingPanelDiffs: next(update, (current.pendingPanelDiffs ?? []).map(fromSessionPendingDiff)).map(toSessionPendingDiff) }));
      };
      return {
        sessionId: args.sessionId,
        userMessageId: args.userMessageId,
        buildPlanPath: args.buildPlanPath,
        projectId: args.project?.id ?? null,
        patchSession: sessionStore.patchSession,
        appendSessionMessage: sessionStore.appendSessionMessage,
        updateSessionMessage: sessionStore.updateSessionMessage,
        upsertSessionToolCall: sessionStore.upsertSessionToolCall,
        setPendingDiffs,
        setAgentChangesets: (update) => {
          if (shown()) paramsRef.current.setAgentChangesets(update);
        },
        setDiffConfirmation: (value) => {
          if (shown()) paramsRef.current.setDiffConfirmation(value);
          else sessionStore.patchSession(sessionId, (current) => ({ ...current, diffConfirmation: value ?? undefined }));
        },
        setActiveProjectKnowledgeGraph: (graph) => {
          if (shown()) paramsRef.current.setActiveProjectKnowledgeGraph(graph);
        },
        setAgentMode: (mode) => {
          if (shown()) paramsRef.current.setAgentMode(mode);
        },
        setPendingApprovals: (update) => setApprovals((current) => ({ ...current, [sessionId]: next(update, current[sessionId] ?? []) })),
        appendTerminal: (chunk) => {
          if (shown()) setTerminalStream((prev) => appendCapped(prev, chunk));
        },
        applyPendingDiff: (diff, options) => void paramsRef.current.applyPendingDiff(diff, options),
        // Applying from the page writes to the project on screen, so only its own conversation may.
        shouldAutoApplyDiff: (autoApplied) => shown() && shouldAutoApplyCodeSpaceDiffs(paramsRef.current.executionPolicyRef.current, autoApplied),
        refreshGitStatus: () => {
          if (args.project && args.project.id === paramsRef.current.activeProject?.id) void paramsRef.current.refreshGitStatus(args.project);
        },
        onRunId: (runId) => {
          const first = run.runId === null;
          run.runId = runId;
          // Only now can another run's stream be told apart and picked up again, so the extra ones close here.
          if (first) queueMicrotask(() => balanceRef.current());
        },
        failRun: run.lifecycle.failRun,
        markTerminal: run.lifecycle.markTerminal,
        setPlanBuildStatus: run.lifecycle.setPlanBuildStatus,
      };
    },
    [],
  );

  /** Persist the newest server event sequence on the session so a reload can resume from it. */
  const recordCursor = useCallback((sessionId: string, runId: string | undefined, sequence: number) => {
    if (!runId) return;
    paramsRef.current.sessionStore.patchSession(sessionId, (current) =>
      current.runCursor?.runId === runId && current.runCursor.sequence >= sequence ? current : { ...current, runCursor: { runId, sequence } },
    );
  }, []);

  /** A stream ended by itself (not parked): the conversation's slot is free, and another run may be caught up with. */
  const closeRun = useCallback((run: ActiveRun) => {
    if (run.parked) return;
    if (runsRef.current.get(run.sessionId) === run) runsRef.current.delete(run.sessionId);
    balanceRef.current();
  }, []);

  /** Follows a run the server has, from the last event this page saw. */
  const followRun = useCallback((sessionId: string, runId: string, lastEventId: string) => {
    const p = paramsRef.current;
    const session = p.sessionStore.sessionsRef.current.find((item) => item.id === sessionId);
    if (!session) return;
    const run = openRun(sessionId, { runId });
    const { lifecycle, abortCtrl } = run;
    const project = p.getProject(session.projectId);
    const deps = buildEventDeps({ sessionId, buildPlanPath: extractBuildPlanPath(session.messages.findLast((message) => message.role === 'user' && !message.metadata?.steered)?.content ?? ''), project, run });
    void executeRunStream({
      lifecycle,
      deps,
      state: createRunEventState(deps),
      signal: abortCtrl.signal,
      getRunId: () => runId,
      readError: readAgentErrorResponse,
      labels: AGENT_STREAM_LABELS,
      reattach: { initialLastEventId: lastEventId, emptyReplayTimeoutMs: REATTACH_EMPTY_REPLAY_MS, abortCtrl },
      onSequence: (sequence, eventRunId) => recordCursor(sessionId, eventRunId ?? runId, sequence),
      openResume: (id, cursor, signal) => fetch(runStreamUrl(id), { headers: { 'Last-Event-ID': cursor ?? lastEventId }, signal }),
    }).finally(() => {
      if (!run.parked) deps.refreshGitStatus();
      closeRun(run);
    });
  }, [buildEventDeps, closeRun, openRun, recordCursor]);

  /**
   * Keeps at most MAX_STREAMS open, the conversation on screen always among them. `turn` also lets a parked run have the place
   * of the one followed longest, so every run is caught up with and settles even while more than that are working.
   */
  const balance = useCallback((turn = false) => {
    const runs = () => [...runsRef.current.values()].sort((a, b) => a.since - b.since);
    const onScreen = paramsRef.current.activeSessionId;
    const shownIds = new Set([...(onScreen ? [onScreen] : []), ...(paramsRef.current.shownSessionIds ?? [])]);
    const unpark = (run: ActiveRun) => {
      const cursor = paramsRef.current.sessionStore.sessionsRef.current.find((item) => item.id === run.sessionId)?.runCursor;
      followRun(run.sessionId, run.runId!, String(cursor?.runId === run.runId ? cursor!.sequence : 0));
    };
    const parkOne = (): boolean => {
      const run = runs().find((item) => !item.parked && !shownIds.has(item.sessionId) && item.runId && item.resumable);
      if (!run) return false;
      run.parked = true;
      run.since = Date.now();
      letGo(run);
      return true;
    };
    const open = () => runs().filter((run) => !run.parked).length;
    for (const id of shownIds) {
      const shown = runsRef.current.get(id);
      if (shown?.parked) unpark(shown);
    }
    if (turn && open() >= MAX_STREAMS && runs().some((run) => run.parked)) {
      const waiting = runs().find((run) => run.parked)!;
      if (parkOne()) unpark(waiting);
    }
    while (open() > MAX_STREAMS && parkOne());
    for (const run of runs()) if (run.parked && open() < MAX_STREAMS) unpark(run);
  }, [followRun]);
  useLayoutEffect(() => {
    balanceRef.current = balance;
  });
  const onScreenId = params.activeSessionId;
  const shownKey = (params.shownSessionIds ?? []).join(',');
  useEffect(() => balance(), [onScreenId, shownKey, balance]);
  useEffect(() => {
    const timer = setInterval(() => balance(true), CATCH_UP_MS);
    return () => clearInterval(timer);
  }, [balance]);

  const handleRunAgent = useCallback(
    async (userPrompt: string, attachments: SelectedMention[] = [], options: CodeSpacePromptOptions = {}) => {
      const p = paramsRef.current;
      // Motivation vs Logic: the left sidebar owns project selection, so every agent run resolves against the
      // same active project snapshot instead of re-deriving a potentially stale root during async hydration.
      const project = p.activeProject;
      if (!project || !project.rootPath) return;
      const { provider, sessionStore } = p;
      const requestedMode = options.modeOverride ?? p.agentMode;
      // A plan revision is not a build, even when its comments mention a plan path.
      const buildPlanPath = options.planRevision ? null : (options.buildPlanPath ?? extractBuildPlanPath(userPrompt));
      const session = p.ensureSession();
      const now = Date.now();
      // A command the person did not type (a resume) is shown as its short label; the run still gets the command.
      const shown = options.shownAs ?? userPrompt;
      const userMessage: CodeSpaceMessage = { id: nowId('msg'), role: 'user', content: shown, createdAt: now };
      const sessionWithPrompt: CodeSpaceAgentSession = {
        ...session,
        title: session.messages.length ? session.title : shown.slice(0, 56),
        status: 'running',
        mode: requestedMode,
        messages: [...session.messages, userMessage],
        toolCallCount: 0,
        clarifyingQuestions: [],
        clarifyingQuestionAnswers: {},
        pendingPanelDiffs: [],
        diffConfirmation: undefined,
        runFeed: [],
        patchHistory: [],
        coverageLedger: undefined,
        runInfo: undefined,
        followRunId: undefined,
        // Root Cause vs Logic: the plan card used to keep its Build affordance forever because build completion
        // was never persisted on the session; track the build lifecycle so the sidebar can hide the action when done.
        planMarkdown:
          buildPlanPath && session.planMarkdown?.filePath === buildPlanPath
            ? { ...session.planMarkdown, buildStatus: 'running' }
            : session.planMarkdown,
        updatedAt: now,
      };

      sessionStore.updateSession(sessionWithPrompt);
      p.setActiveSessionId(sessionWithPrompt.id);
      setTerminalStream('');
      p.setPendingDiffs([]);
      p.setDiffConfirmation(null);
      setApprovals((current) => ({ ...current, [sessionWithPrompt.id]: [] }));
      setJoinedSessionIds((current) => current.filter((id) => id !== sessionWithPrompt.id));

      const run = openRun(sessionWithPrompt.id, { buildPlanPath });
      const { lifecycle, abortCtrl } = run;

      const openTabs = p.tabs.map((tab) => tab.path).filter((path): path is string => Boolean(path));
      const model = resolveModel(provider);
      const apiKey = resolveApiKey(provider);
      const agentPromptContent = options.agentPrompt ?? userPrompt;
      const idempotencyKey = options.idempotencyKey ?? `send-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      // Root Cause vs Logic: instructions were leaking into the chat feed, so stored user messages stay concise and
      // we only merge the customization text while preparing the agent payload. The optional `agentPrompt` override
      // lets us deliver plan guidance without exposing it in the UI.
      const latestHistory = buildAgentRuntimeHistory(sessionWithPrompt.messages, userMessage.id, agentPromptContent, p.codeSpaceInstruction);

      // Fire-and-forget: auto-name the session on the first message, in parallel with the agent run.
      if (session.messages.length === 0 && session.title === 'New coding session') {
        void nameSessionAsync(
          session.id,
          userPrompt.slice(0, 100),
          {
            providerId: provider.provider,
            model,
            apiKey,
            endpoint: provider.provider === 'local' ? (provider.localBaseUrl ?? undefined) : provider.endpoint,
          },
          (id, title) => {
            // Re-check at patch time to avoid overwriting a manual rename that arrived
            // between submit and the LLM naming response.
            sessionStore.patchSession(id, (s) =>
              s.title === 'New coding session' || s.title === userPrompt.slice(0, 56) ? { ...s, title, updatedAt: Date.now() } : s,
            );
            // Kept on the server too, or another browser and the phone show the whole first message instead.
            void changeConversationList({ action: 'name', sessionId: id, title }).catch(() => undefined);
          },
          'code-space',
        );
      }

      const deps = buildEventDeps({ sessionId: sessionWithPrompt.id, userMessageId: userMessage.id, buildPlanPath, project, run });
      // A run in its own copy keeps the conversation's later runs in that copy too.
      if (options.ownCopy) deps.patchSession(sessionWithPrompt.id, (current) => ({ ...current, ownCopy: true }));
      const state = createRunEventState(deps);
      balance();

      await executeRunStream({
        lifecycle,
        deps,
        state,
        signal: abortCtrl.signal,
        onSequence: (sequence, runId) => recordCursor(sessionWithPrompt.id, runId ?? run.runId ?? undefined, sequence),
        getRunId: () => run.runId,
        readError: readAgentErrorResponse,
        abortedBuildMessage: buildPlanPath ? 'Build was aborted before completion.' : undefined,
        labels: AGENT_STREAM_LABELS,
        // The request never reached the agent: keep the person's message with what was sent, marked for a Retry, and leave the
        // conversation as it was before, not failed or blocked.
        onNotSent: ({ reason }) => {
          deps.updateSessionMessage(sessionWithPrompt.id, userMessage.id, (message) => ({
            ...message,
            metadata: { ...message.metadata, notSent: true, notSentReason: reason, retry: { mentions: attachments, options: { ...options, idempotencyKey } } },
          }));
          deps.patchSession(sessionWithPrompt.id, (current) => ({ ...current, status: session.status, updatedAt: Date.now() }));
        },
        openInitial: (signal) =>
          fetch('/api/code-space/agent', {
            method: 'POST',
            // The same key on a retry: the server refuses a second copy of a request it already took.
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
            body: JSON.stringify({
              sessionId: sessionWithPrompt.id,
              projectRoot: project.rootPath,
              projectName: project.name,
              messages: latestHistory,
              images: options.images ?? [],
              ...(options.files?.length ? { files: options.files } : {}),
              ...(options.ownCopy ? { ownCopy: true } : {}),
              ...(options.copyFrom ? { copyFrom: options.copyFrom } : {}),
              model,
              providerId: provider.provider,
              apiKey,
              endpoint: provider.provider === 'local' ? provider.localBaseUrl : provider.endpoint,
              localTemperature: provider.provider === 'local' ? provider.localTemperature : undefined,
              localContextWindow: provider.provider === 'local' ? provider.localContextWindow : undefined,
              openTabs,
              mode: requestedMode,
              // Another agent does the work in Code mode only; Ask and Plan go to Codoptic.
              ...agentRequestField(requestedMode, session.agent),
              thinking: p.thinking,
              effort: p.effort,
              // Confirm mode must always surface the accept/reject diff panel and never write to disk on
              // its own, so it runs the loop in suggest_only autonomy (edits become pending diff_proposed
              // events). Auto mode applies edits during the loop with checkpoints.
              autonomy:
                // With Full access on, the server raises this to it (runtime/fullAccess.ts).
                p.executionPolicyRef.current === 'auto' || isFullAccessOn() ? 'auto_safe_tools' : 'suggest_only',
              planRevision: options.planRevision,
              // A saved diagram is sent as its DSL text, read now; a deleted or oversized one is dropped.
              attachments: attachments.flatMap((mention) => {
                const attachment = runtimeAttachmentFor(mention, readSavedDiagramRefs());
                return attachment ? [attachment] : [];
              }),
            }),
            signal,
          }),
        openResume: (runId, lastEventId, signal) =>
          fetch(runStreamUrl(runId), { headers: lastEventId ? { 'Last-Event-ID': lastEventId } : undefined, signal }),
      }).finally(() => closeRun(run));
    },
    [balance, buildEventDeps, closeRun, openRun, recordCursor],
  );

  // The answer to "Keep these changes?". Confirm: the server writes what is still only proposed, then checks and repairs.
  // Cancel: it undoes what was written. Streams the same SSE protocol as the run.
  const handleDiffDecision = useCallback(
    async (decision: 'confirm' | 'cancel') => {
      const p = paramsRef.current;
      const gate = p.diffConfirmation;
      const project = p.activeProject;
      if (!gate || !project) {
        p.setDiffConfirmation(null);
        return;
      }
      const { provider, sessionStore } = p;
      const model = resolveModel(provider);
      const apiKey = resolveApiKey(provider);
      const endpoint = provider.provider === 'local' ? provider.localBaseUrl : provider.endpoint;

      p.setDiffConfirmation(null);
      // A card is done when the server says its file is written (file_applied), never before.
      let settled = false;
      sessionStore.patchSession(gate.sessionId, (current) => ({
        ...current,
        status: decision === 'cancel' ? 'reviewing' : 'checking',
        updatedAt: Date.now(),
      }));

      const run = openRun(gate.sessionId, { runId: gate.runId, resumable: false });
      const { lifecycle, abortCtrl } = run;

      const deps = buildEventDeps({ sessionId: gate.sessionId, buildPlanPath: null, project, run });
      const state = createRunEventState(deps);

      await executeRunStream({
        lifecycle,
        deps,
        state,
        handler: (event, eventDeps, eventState) => {
          if (event.type === 'file_applied' || event.type === 'agent_done') settled = true;
          if (event.type === 'structured_event') {
            const { type, payload } = event.event;
            if (type === 'file.reverted' || (type === 'run.completed' && (payload as { status?: string } | undefined)?.status !== 'awaiting_review')) settled = true;
          }
          handleValidationEvent(event, eventDeps, eventState);
        },
        signal: abortCtrl.signal,
        // Resuming would replay the whole run from the start (this stream carries no event ids), which
        // would re-apply the earlier phases; validation is short, so a drop is reported instead.
        getRunId: () => null,
        readError: readAgentErrorResponse,
        labels: VALIDATION_STREAM_LABELS,
        openInitial: async (signal) =>
          fetch('/api/code-space/runs/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              runId: gate.runId,
              projectRoot: project.rootPath,
              projectName: project.name,
              model,
              providerId: provider.provider,
              apiKey,
              endpoint,
              thinking: p.thinking,
              effort: p.effort,
              decision,
              decided: decision === 'confirm' ? await p.settleReviews(gate.files.map((file) => file.path)) : [],
            }),
            signal,
          }),
        openResume: () => Promise.reject(new Error('Validation streams cannot be resumed.')),
      }).finally(() => closeRun(run));
      // Nothing was written or undone (a file had changed, no key, no connection): the question still stands.
      if (!settled) {
        sessionStore.patchSession(gate.sessionId, (current) => ({ ...current, diffConfirmation: gate, updatedAt: Date.now() }));
        if (paramsRef.current.activeSessionId === gate.sessionId) p.setDiffConfirmation(gate);
      }
    },
    [buildEventDeps, closeRun, openRun],
  );

  /** The run this conversation's messages go to, or null before it has started. Never another conversation's. */
  const activeRunIdFor = (sessionId: string | null | undefined): string | null => (sessionId ? runsRef.current.get(sessionId)?.runId ?? null : null);

  const handleSteer = useCallback(async (text: string, mode: 'queue' | 'steer' | 'interrupt' = 'queue'): Promise<RequestOutcome> => {
    const sessionId = paramsRef.current.activeSessionId;
    const runId = activeRunIdFor(sessionId);
    if (!runId) return { ok: false, error: 'The run has not started yet, so your message could not be delivered.' };
    const outcome = await sendSteerRequest(runId, text, mode, paramsRef.current.request);
    // A queued message stays editable until the agent reads it, so keep its id with the session.
    if (outcome.ok && mode === 'queue' && outcome.messageId && sessionId) {
      const id = outcome.messageId;
      paramsRef.current.sessionStore.patchSession(sessionId, (current) => ({
        ...current,
        // The server's echo may have arrived first and already added it.
        queuedMessages: (current.queuedMessages ?? []).some((item) => item.id === id) ? current.queuedMessages : [...(current.queuedMessages ?? []), { id, text: text.trim() }],
      }));
    }
    return outcome;
  }, []);

  const handleEditQueued = useCallback(async (messageId: string, text: string): Promise<RequestOutcome> => {
    const sessionId = paramsRef.current.activeSessionId;
    const runId = activeRunIdFor(sessionId);
    if (!runId || !sessionId) return { ok: false, error: 'The run is not active.' };
    const outcome = await editQueuedMessageRequest(runId, messageId, text, paramsRef.current.request);
    const patch = outcome.ok
      ? (queued: NonNullable<CodeSpaceAgentSession['queuedMessages']>) => queued.map((item) => (item.id === messageId ? { ...item, text: text.trim() } : item))
      : outcome.gone
        ? (queued: NonNullable<CodeSpaceAgentSession['queuedMessages']>) => queued.filter((item) => item.id !== messageId)
        : null;
    if (patch) paramsRef.current.sessionStore.patchSession(sessionId, (current) => ({ ...current, queuedMessages: patch(current.queuedMessages ?? []) }));
    return outcome;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRemoveQueued = useCallback(async (messageId: string): Promise<RequestOutcome> => {
    const sessionId = paramsRef.current.activeSessionId;
    const runId = activeRunIdFor(sessionId);
    if (!runId || !sessionId) return { ok: false, error: 'The run is not active.' };
    const outcome = await removeQueuedMessageRequest(runId, messageId, paramsRef.current.request);
    // Gone means the agent already read it: it is no longer queued either way.
    if (outcome.ok || outcome.gone) {
      paramsRef.current.sessionStore.patchSession(sessionId, (current) => ({
        ...current,
        queuedMessages: (current.queuedMessages ?? []).filter((item) => item.id !== messageId),
      }));
    }
    return outcome;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Stop: ask the server to cancel, then stop reading, then record 'cancelled' (not blocked/failed). */
  const handleCancelRun = useCallback(async () => {
    const sessionId = paramsRef.current.activeSessionId;
    const active = sessionId ? runsRef.current.get(sessionId) : undefined;
    if (!active) {
      if (sessionId) markRunning(sessionId, false);
      return;
    }
    if (stoppingRef.current.has(active)) return;
    stoppingRef.current.add(active);
    active.lifecycle.markCancelledByUser();
    const runId = active.runId;
    if (runId) {
      const outcome = await sendCancelRequest(runId, paramsRef.current.request);
      if (!outcome.ok && active.lifecycle.isCurrent()) {
        paramsRef.current.sessionStore.appendSessionMessage(active.sessionId, {
          id: nowId('msg'),
          role: 'system',
          content: `Stop not confirmed. The server did not confirm the stop (${outcome.error ?? 'unknown error'}), so the run may still be going.`,
          createdAt: Date.now(),
        });
      }
    }
    active.abortCtrl.abort();
    // The stream is closed above, so the run.cancelled that would clear this run's cards never reaches the page. The stop
    // has ended them: the server forgets a stopped run's waiting calls, so a card left here could only fail if pressed.
    setApprovals((current) => ({ ...current, [active.sessionId]: (current[active.sessionId] ?? []).filter((item) => runId !== null && item.runId !== runId) }));
    active.lifecycle.finishCancelled();
    if (runsRef.current.get(active.sessionId) === active) runsRef.current.delete(active.sessionId);
  }, [markRunning]);

  /**
   * Page-load reattach: a reload, network drop or sleep no longer cancels a run server-side, so a
   * persisted session that still says it is running is followed again via the resume stream and the
   * replayed structured events settle it into its real terminal state. Idempotent per session.
   */
  const reattachInFlightSessions = useCallback((forced: ReadonlySet<string> = new Set()) => {
    const p = paramsRef.current;
    const sessions = p.sessionStore.sessionsRef.current;
    const attempted = reattachAttemptedRef.current;
    // A run this page already follows, or has just started, is neither lost nor in need of following.
    const known = new Set([...attempted, ...runsRef.current.keys()]);

    for (const orphan of selectOrphanedInFlightSessions(sessions, known)) {
      attempted.add(orphan.id);
      p.sessionStore.patchSession(orphan.id, (current) => applyRunInterrupted(current));
      p.sessionStore.appendSessionMessage(orphan.id, { id: nowId('msg'), role: 'system', content: `⚠ ${INTERRUPTED_NOTICE}`, createdAt: Date.now() });
    }

    for (const candidate of selectReattachCandidates(sessions, known, forced)) {
      const { session, runId, lastEventId } = candidate;
      attempted.add(session.id);
      // The session was interrupted by a lost connection (Try again, or a reload): show it running while the replay settles it.
      if (forced.has(session.id) || session.connectionLost) {
        p.sessionStore.patchSession(session.id, (current) => ({ ...current, status: 'running', connectionLost: undefined, runtimePhase: undefined, updatedAt: Date.now() }));
      }
      setJoinedSessionIds((current) => (current.includes(session.id) ? current : [...current, session.id]));
      followRun(session.id, runId, lastEventId);
    }
    balance();
  }, [balance, followRun]);

  /**
   * A goal outlives the server: after a restart it goes on under a run this page did not start. While a session's run is lost
   * and its goal was still active, ask the server which run is working on it, and follow that one.
   */
  const followRestartedGoals = useCallback(async () => {
    const store = paramsRef.current.sessionStore;
    for (const session of selectLostGoalSessions(store.sessionsRef.current)) {
      const goal = await fetchGoal(session.id);
      if (!goal) continue;
      const followed = goal.status === 'active' && goal.runId && goal.runId !== latestRunId(session) ? goal.runId : null;
      if (!followed && goal.status === 'active') continue;
      store.patchSession(session.id, (current) => ({
        ...current,
        runInfo: current.runInfo ? { ...current.runInfo, goal } : current.runInfo,
        ...(followed ? { followRunId: followed, runCursor: { runId: followed, sequence: 0 }, status: 'running' as const, connectionLost: undefined, runtimePhase: undefined } : {}),
        updatedAt: Date.now(),
      }));
      if (followed) {
        reattachAttemptedRef.current.delete(session.id);
        reattachInFlightSessions();
      }
    }
  }, [reattachInFlightSessions]);

  const goalLost = selectLostGoalSessions(params.sessions).length > 0;
  useEffect(() => {
    if (!goalLost) return;
    void followRestartedGoals();
    const timer = setInterval(() => void followRestartedGoals(), GOAL_FOLLOW_MS);
    return () => clearInterval(timer);
  }, [goalLost, followRestartedGoals]);

  /** An answer sent from a phone or by email starts a run this page did not. Show what was said, and follow it. */
  useEffect(() => {
    const look = async () => {
      const { sessionsRef, patchSession } = paramsRef.current.sessionStore;
      if (document.visibilityState === 'hidden' || !sessionsRef.current.length) return;
      const away = await fetchAwayRuns();
      const found = selectAwayRuns(sessionsRef.current, away).filter(({ session }) => !runsRef.current.has(session.id));
      for (const { session, run } of found) {
        reattachAttemptedRef.current.delete(session.id);
        patchSession(session.id, (current) => (latestRunId(current) === run.fromRunId ? withAwayRun(current, run) : current));
        if (run.decision && paramsRef.current.activeSessionId === session.id) {
          paramsRef.current.setDiffConfirmation(null);
          if (run.decision === 'cancel') paramsRef.current.setPendingDiffs([]);
        }
      }
      if (found.length) reattachInFlightSessions();
    };
    void look();
    const timer = setInterval(() => void look(), AWAY_FOLLOW_MS);
    const onVisible = () => void look();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reattachInFlightSessions]);

  // A session deleted while its run was being followed must not keep a stream open.
  const sessionsForGuard = params.sessions;
  useEffect(() => {
    for (const [sessionId, run] of runsRef.current) {
      if (!sessionsForGuard.some((session) => session.id === sessionId)) {
        letGo(run);
        runsRef.current.delete(sessionId);
        markRunning(sessionId, false);
      }
    }
  }, [sessionsForGuard, markRunning]);

  // Unmount: stop following everything.
  useEffect(() => {
    const runs = runsRef.current;
    return () => {
      // The runs go on at the server; the next page follows them again.
      for (const run of runs.values()) letGo(run);
      runs.clear();
    };
  }, []);

  /** Try again after a lost connection: follow the same run again from the last event seen. */
  const reconnectSession = useCallback((sessionId: string) => reattachInFlightSessions(new Set([sessionId])), [reattachInFlightSessions]);

  /** Restore files for a run before an Edit-prompt rewind; the caller must not truncate chat on failure. */
  const restoreRunCheckpoint = useCallback(
    (runId: string) => restoreCheckpointForRun(runId, paramsRef.current.request),
    [],
  );

  const setPendingApprovals = useCallback((update: SetStateAction<PendingToolApproval[]>) => {
    const sessionId = paramsRef.current.activeSessionId;
    if (sessionId) setApprovals((current) => ({ ...current, [sessionId]: typeof update === 'function' ? update(current[sessionId] ?? []) : update }));
  }, []);

  return {
    /** The conversation on screen has a run. */
    agentRunning: !!onScreenId && runningSessionIds.includes(onScreenId),
    /** Every conversation with a run. */
    runningSessionIds,
    terminalStream,
    pendingApprovals: (onScreenId && approvals[onScreenId]) || NO_APPROVALS,
    /** Another conversation's pending approvals and running state, for a pane that is not the active one. */
    approvalsFor: (sessionId: string | null | undefined) => (sessionId && approvals[sessionId]) || NO_APPROVALS,
    isRunningFor: (sessionId: string | null | undefined) => !!sessionId && runningSessionIds.includes(sessionId),
    setPendingApprovals,
    connection: (onScreenId && connections[onScreenId]) || null,
    handleRunAgent,
    handleDiffDecision,
    handleSteer,
    handleEditQueued,
    handleRemoveQueued,
    handleCancelRun,
    restoreRunCheckpoint,
    reattachInFlightSessions,
    reconnectSession,
    /** Those followed after a reload or started elsewhere. */
    reattachedSessionIds: joinedSessionIds.filter((id) => runningSessionIds.includes(id)),
  };
}
