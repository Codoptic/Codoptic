'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { resolveApiKey, resolveModel, type ProviderSettings } from './runProvider';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceAgentSession, CodeSpaceEditorTab, CodeSpaceMessage, CodeSpaceProject } from '@/lib/code-space/core';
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
import { BUILD_RUN_WATCHDOG_MS, nowId, readAgentErrorResponse } from './helpers';
import { createRunLifecycle, type RunLifecycle } from './runLifecycle';
import type { SessionStore } from './useSessionStore';
import type { WorkspaceRequest } from './useRequestScope';
import type { AgentChangeset, DiffConfirmationState, KnowledgeGraphSummary } from './types';
import type { RuntimeScaleProfile } from '../AgentPanel';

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
  scaleProfileRef: { readonly current: RuntimeScaleProfile };
  sessionStore: Pick<SessionStore, 'sessionsRef' | 'updateSession' | 'patchSession' | 'appendSessionMessage' | 'updateSessionMessage' | 'upsertSessionToolCall'>;
  ensureSession: () => CodeSpaceAgentSession;
  /** All sessions (state), so a reattached run can be dropped when its session is deleted. */
  sessions: CodeSpaceAgentSession[];
  /** Session the user is looking at: Stop and steer target a reattached run through it. */
  activeSessionId: string | null;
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
  /** Set for reattached runs, which never populate lastRunIdRef. */
  runId?: string;
  lifecycle: RunLifecycle;
  abortCtrl: AbortController;
  sessionId: string;
}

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

  const [agentRunning, setAgentRunning] = useState(false);
  const [terminalStream, setTerminalStream] = useState('');
  const [pendingApprovals, setPendingApprovals] = useState<PendingToolApproval[]>([]);
  const [connection, setConnection] = useState<StreamConnectionState | null>(null);

  const [reattachedSessionIds, setReattachedSessionIds] = useState<string[]>([]);
  const reattachedRunsRef = useRef(new Map<string, ActiveRun>());
  /** Sessions already handled this page load: reattach happens at most once per session. */
  const reattachAttemptedRef = useRef(new Set<string>());

  const stoppingRef = useRef(new WeakSet<ActiveRun>());
  const lastRunIdRef = useRef<string | null>(null);
  const runningSessionIdRef = useRef<string | null>(null);
  const activeRunTokenRef = useRef<string | null>(null);
  const agentAbortRef = useRef<AbortController | null>(null);
  const activeRunRef = useRef<ActiveRun | null>(null);

  const ownershipRefs = {
    token: activeRunTokenRef,
    sessionId: runningSessionIdRef,
    abort: agentAbortRef,
  };

  const buildEventDeps = useCallback(
    (args: { sessionId: string; userMessageId?: string; buildPlanPath: string | null; project: CodeSpaceProject | null; lifecycle: RunLifecycle; reattached?: boolean }): AgentEventDeps => {
      const p = paramsRef.current;
      const { sessionStore } = p;
      return {
        sessionId: args.sessionId,
        userMessageId: args.userMessageId,
        buildPlanPath: args.buildPlanPath,
        projectId: args.project?.id ?? null,
        patchSession: sessionStore.patchSession,
        appendSessionMessage: sessionStore.appendSessionMessage,
        updateSessionMessage: sessionStore.updateSessionMessage,
        upsertSessionToolCall: sessionStore.upsertSessionToolCall,
        setPendingDiffs: p.setPendingDiffs,
        setAgentChangesets: p.setAgentChangesets,
        setDiffConfirmation: p.setDiffConfirmation,
        setActiveProjectKnowledgeGraph: p.setActiveProjectKnowledgeGraph,
        setAgentMode: p.setAgentMode,
        setPendingApprovals,
        appendTerminal: (chunk) => setTerminalStream((prev) => appendCapped(prev, chunk)),
        applyPendingDiff: (diff, options) => void paramsRef.current.applyPendingDiff(diff, options),
        shouldAutoApplyDiff: (autoApplied) => shouldAutoApplyCodeSpaceDiffs(paramsRef.current.executionPolicyRef.current, autoApplied),
        refreshGitStatus: () => {
          if (args.project) void paramsRef.current.refreshGitStatus(args.project);
        },
        // A reattached run replays run.created too; it must not steal the global id used by steer/cancel of a live run.
        onRunId: (runId) => {
          if (!args.reattached) lastRunIdRef.current = runId;
        },
        failRun: args.lifecycle.failRun,
        markTerminal: args.lifecycle.markTerminal,
        setPlanBuildStatus: args.lifecycle.setPlanBuildStatus,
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
      const runToken = nowId('run');

      const session = p.ensureSession();
      const now = Date.now();
      const userMessage: CodeSpaceMessage = { id: nowId('msg'), role: 'user', content: userPrompt, createdAt: now };
      const sessionWithPrompt: CodeSpaceAgentSession = {
        ...session,
        title: session.messages.length ? session.title : userPrompt.slice(0, 56),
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
      runningSessionIdRef.current = sessionWithPrompt.id;
      activeRunTokenRef.current = runToken;
      lastRunIdRef.current = null;

      const abortCtrl = new AbortController();
      agentAbortRef.current = abortCtrl;
      setAgentRunning(true);
      setConnection(null);
      setTerminalStream('');
      p.setPendingDiffs([]);
      p.setDiffConfirmation(null);

      const lifecycle = createRunLifecycle({
        token: runToken,
        sessionId: sessionWithPrompt.id,
        abortCtrl,
        refs: ownershipRefs,
        setAgentRunning,
        setConnection,
        patchSession: sessionStore.patchSession,
        appendSessionMessage: sessionStore.appendSessionMessage,
        buildPlanPath,
        watchdogMs: BUILD_RUN_WATCHDOG_MS,
      });
      activeRunRef.current = { lifecycle, abortCtrl, sessionId: sessionWithPrompt.id };
      lifecycle.armWatchdog();

      const openTabs = p.tabs.map((tab) => tab.path).filter((path): path is string => Boolean(path));
      const model = resolveModel(provider);
      const apiKey = resolveApiKey(provider);
      const enableThinking = provider.provider === 'anthropic';
      const agentPromptContent = options.agentPrompt ?? userPrompt;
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
          },
          'code-space',
        );
      }

      const deps = buildEventDeps({ sessionId: sessionWithPrompt.id, userMessageId: userMessage.id, buildPlanPath, project, lifecycle });
      const state = createRunEventState(deps);

      await executeRunStream({
        lifecycle,
        deps,
        state,
        signal: abortCtrl.signal,
        onSequence: (sequence, runId) => recordCursor(sessionWithPrompt.id, runId ?? lastRunIdRef.current ?? undefined, sequence),
        getRunId: () => lastRunIdRef.current,
        readError: readAgentErrorResponse,
        abortedBuildMessage: buildPlanPath ? 'Build was aborted before completion.' : undefined,
        labels: AGENT_STREAM_LABELS,
        openInitial: (signal) =>
          fetch('/api/code-space/agent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sessionId: sessionWithPrompt.id,
              projectRoot: project.rootPath,
              projectName: project.name,
              messages: latestHistory,
              images: options.images ?? [],
              model,
              providerId: provider.provider,
              apiKey,
              endpoint: provider.provider === 'local' ? provider.localBaseUrl : provider.endpoint,
              localTemperature: provider.provider === 'local' ? provider.localTemperature : undefined,
              localContextWindow: provider.provider === 'local' ? provider.localContextWindow : undefined,
              localThinking: provider.provider === 'local' ? provider.localThinking : undefined,
              openTabs,
              mode: requestedMode,
              toolBudget: sessionWithPrompt.toolBudget,
              scaleProfile: p.scaleProfileRef.current,
              // Confirm mode must always surface the accept/reject diff panel and never write to disk on
              // its own, so it runs the loop in suggest_only autonomy (edits become pending diff_proposed
              // events). Auto mode applies edits during the loop with checkpoints.
              autonomy:
                p.scaleProfileRef.current === 'full_access_local' && p.executionPolicyRef.current === 'auto'
                  ? 'full_access_local'
                  : p.executionPolicyRef.current === 'auto'
                    ? 'auto_safe_tools'
                    : 'suggest_only',
              enableThinking,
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
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buildEventDeps],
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
      const runToken = nowId('run');
      const model = resolveModel(provider);
      const apiKey = resolveApiKey(provider);
      const endpoint = provider.provider === 'local' ? provider.localBaseUrl : provider.endpoint;

      p.setDiffConfirmation(null);
      setAgentRunning(true);
      setConnection(null);
      const abortCtrl = new AbortController();
      agentAbortRef.current = abortCtrl;
      runningSessionIdRef.current = gate.sessionId;
      activeRunTokenRef.current = runToken;
      lastRunIdRef.current = gate.runId;
      // A card is done when the server says its file is written (file_applied), never before.
      let settled = false;
      sessionStore.patchSession(gate.sessionId, (current) => ({
        ...current,
        status: decision === 'cancel' ? 'reviewing' : 'checking',
        updatedAt: Date.now(),
      }));

      const lifecycle = createRunLifecycle({
        token: runToken,
        sessionId: gate.sessionId,
        abortCtrl,
        refs: ownershipRefs,
        setAgentRunning,
        setConnection,
        patchSession: sessionStore.patchSession,
        appendSessionMessage: sessionStore.appendSessionMessage,
      });
      activeRunRef.current = { lifecycle, abortCtrl, sessionId: gate.sessionId };

      const deps = buildEventDeps({ sessionId: gate.sessionId, buildPlanPath: null, project, lifecycle });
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
              decision,
              decided: decision === 'confirm' ? await p.settleReviews(gate.files.map((file) => file.path)) : [],
            }),
            signal,
          }),
        openResume: () => Promise.reject(new Error('Validation streams cannot be resumed.')),
      });
      // Nothing was written or undone (a file had changed, no key, no connection): the question still stands.
      if (!settled) {
        sessionStore.patchSession(gate.sessionId, (current) => ({ ...current, diffConfirmation: gate, updatedAt: Date.now() }));
        if (paramsRef.current.activeSessionId === gate.sessionId) p.setDiffConfirmation(gate);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buildEventDeps],
  );

  const handleSteer = useCallback(async (text: string, mode: 'queue' | 'steer' | 'interrupt' = 'queue'): Promise<RequestOutcome> => {
    const sessionId = paramsRef.current.activeSessionId;
    const reattachedRunId = sessionId ? reattachedRunsRef.current.get(sessionId)?.runId : undefined;
    const runId = reattachedRunId ?? lastRunIdRef.current;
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

  /** The run id the active session's messages go to, or null before it has started. */
  const activeRunIdFor = (sessionId: string | null | undefined): string | null => {
    const reattachedRunId = sessionId ? reattachedRunsRef.current.get(sessionId)?.runId : undefined;
    return reattachedRunId ?? lastRunIdRef.current ?? null;
  };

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
    const reattached = paramsRef.current.activeSessionId ? reattachedRunsRef.current.get(paramsRef.current.activeSessionId) : undefined;
    const active = activeRunRef.current ?? reattached;
    if (!active) {
      setAgentRunning(false);
      return;
    }
    if (stoppingRef.current.has(active)) return;
    stoppingRef.current.add(active);
    active.lifecycle.markCancelledByUser();
    const runId = active.runId ?? lastRunIdRef.current;
    if (runId) {
      const outcome = await sendCancelRequest(runId, paramsRef.current.request);
      if (!outcome.ok && active.lifecycle.isCurrent()) {
        paramsRef.current.sessionStore.appendSessionMessage(active.sessionId, {
          id: nowId('msg'),
          role: 'system',
          content: `⚠ Stopped here, but the server did not confirm the cancellation (${outcome.error ?? 'unknown error'}). The run may still be active.`,
          createdAt: Date.now(),
        });
      }
    }
    active.abortCtrl.abort();
    active.lifecycle.finishCancelled();
    if (activeRunRef.current === active) activeRunRef.current = null;
    if (reattached === active) reattachedRunsRef.current.delete(active.sessionId);
  }, []);

  /**
   * Page-load reattach: a reload, network drop or sleep no longer cancels a run server-side, so a
   * persisted session that still says it is running is followed again via the resume stream and the
   * replayed structured events settle it into its real terminal state. Idempotent per session.
   */
  const reattachInFlightSessions = useCallback((forced: ReadonlySet<string> = new Set()) => {
    const p = paramsRef.current;
    const sessions = p.sessionStore.sessionsRef.current;
    const attempted = reattachAttemptedRef.current;

    for (const orphan of selectOrphanedInFlightSessions(sessions, attempted)) {
      attempted.add(orphan.id);
      p.sessionStore.patchSession(orphan.id, (current) => applyRunInterrupted(current));
      p.sessionStore.appendSessionMessage(orphan.id, { id: nowId('msg'), role: 'system', content: `⚠ ${INTERRUPTED_NOTICE}`, createdAt: Date.now() });
    }

    for (const candidate of selectReattachCandidates(sessions, attempted, forced)) {
      const { session, runId, lastEventId } = candidate;
      attempted.add(session.id);
      // The session was interrupted by a lost connection (Try again, or a reload): show it running while the replay settles it.
      if (forced.has(session.id) || session.connectionLost) {
        p.sessionStore.patchSession(session.id, (current) => ({ ...current, status: 'running', connectionLost: undefined, runtimePhase: undefined, updatedAt: Date.now() }));
      }
      const abortCtrl = new AbortController();
      const token = `reattach:${session.id}:${Date.now()}`;
      // Per-run ownership refs: a reattached run must not contend with (or be cancelled by) the single live-run slot.
      const refs = { token: { current: token as string | null }, sessionId: { current: session.id as string | null }, abort: { current: abortCtrl as AbortController | null } };
      const lifecycle = createRunLifecycle({
        token,
        sessionId: session.id,
        abortCtrl,
        refs,
        setAgentRunning: (running) =>
          setReattachedSessionIds((current) => (running ? (current.includes(session.id) ? current : [...current, session.id]) : current.filter((id) => id !== session.id))),
        setConnection: () => undefined,
        patchSession: p.sessionStore.patchSession,
        appendSessionMessage: p.sessionStore.appendSessionMessage,
      });
      const active: ActiveRun = { runId, lifecycle, abortCtrl, sessionId: session.id };
      reattachedRunsRef.current.set(session.id, active);
      setReattachedSessionIds((current) => (current.includes(session.id) ? current : [...current, session.id]));

      const project = p.getProject(session.projectId);
      const deps = buildEventDeps({ sessionId: session.id, buildPlanPath: extractBuildPlanPath(session.messages.findLast((message) => message.role === 'user' && !message.metadata?.steered)?.content ?? ''), project, lifecycle, reattached: true });
      const state = createRunEventState(deps);
      void executeRunStream({
        lifecycle,
        deps,
        state,
        signal: abortCtrl.signal,
        getRunId: () => runId,
        readError: readAgentErrorResponse,
        labels: AGENT_STREAM_LABELS,
        reattach: { initialLastEventId: lastEventId, emptyReplayTimeoutMs: REATTACH_EMPTY_REPLAY_MS, abortCtrl },
        onSequence: (sequence, eventRunId) => recordCursor(session.id, eventRunId ?? runId, sequence),
        openResume: (id, cursor, signal) =>
          fetch(runStreamUrl(id), { headers: { 'Last-Event-ID': cursor ?? lastEventId }, signal }),
      }).finally(() => {
        if (reattachedRunsRef.current.get(session.id) === active) reattachedRunsRef.current.delete(session.id);
        if (project) void paramsRef.current.refreshGitStatus(project);
      });
    }
  }, [buildEventDeps, recordCursor]);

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
      const found = selectAwayRuns(sessionsRef.current, away).filter(({ session }) => runningSessionIdRef.current !== session.id);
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
    for (const [sessionId, run] of reattachedRunsRef.current) {
      if (!sessionsForGuard.some((session) => session.id === sessionId)) {
        run.abortCtrl.abort();
        reattachedRunsRef.current.delete(sessionId);
      }
    }
  }, [sessionsForGuard]);

  // Unmount: stop following everything.
  useEffect(() => {
    const runs = reattachedRunsRef.current;
    return () => {
      for (const run of runs.values()) run.abortCtrl.abort();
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

  return {
    agentRunning,
    terminalStream,
    pendingApprovals,
    setPendingApprovals,
    connection,
    handleRunAgent,
    handleDiffDecision,
    handleSteer,
    handleEditQueued,
    handleRemoveQueued,
    handleCancelRun,
    restoreRunCheckpoint,
    reattachInFlightSessions,
    reconnectSession,
    reattachedSessionIds,
  };
}
