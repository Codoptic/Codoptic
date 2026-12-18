'use client';

import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { providerUsesCustomModel } from '@/lib/agent/utils/provider-models';
import type { useDiagramStore } from '@/lib/state/store';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import type { CodeSpaceAgentSession, CodeSpaceEditorTab, CodeSpaceMessage, CodeSpaceProject } from '@/lib/code-space/core';
import { shouldAutoApplyCodeSpaceDiffs, type CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';
import type { SelectedMention } from '@/lib/code-space/mentions/types';
import { nameSessionAsync } from '@/lib/code-space/sessionNaming';
import { extractBuildPlanPath, type CodeSpacePromptOptions } from '@/lib/code-space/planBuild';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';
import { appendCapped } from '@/lib/code-space/client/boundedBuffer';
import type { StreamConnectionState } from '@/lib/code-space/client/streamReconnect';
import { restoreCheckpointForRun, runStreamUrl, sendCancelRequest, sendSteerRequest, type RequestOutcome } from '@/lib/code-space/client/runRequests';
import { buildAgentRuntimeHistory } from '../agentRuntimeHistory';
import type { CodeSpacePendingDiff } from '../diffHunks';
import { handleValidationEvent, createRunEventState, type AgentEventDeps } from './agentEvents';
import { AGENT_STREAM_LABELS, VALIDATION_STREAM_LABELS, executeRunStream } from './agentRunExecutor';
import { BUILD_RUN_WATCHDOG_MS, getApiKey, nowId, readAgentErrorResponse } from './helpers';
import { createRunLifecycle, type RunLifecycle } from './runLifecycle';
import type { SessionStore } from './useSessionStore';
import type { WorkspaceRequest } from './useRequestScope';
import type { AgentChangeset, DiffConfirmationState, KnowledgeGraphSummary } from './types';
import type { RuntimeScaleProfile } from '../AgentPanel';

type ProviderSettings = ReturnType<typeof useDiagramStore.getState>['provider'];

export interface UseAgentRunParams {
  activeProject: CodeSpaceProject | null;
  agentMode: CodeSpaceAgentMode;
  tabs: CodeSpaceEditorTab[];
  codeSpaceInstruction: string;
  provider: ProviderSettings;
  diffConfirmation: DiffConfirmationState | null;
  executionPolicyRef: { readonly current: CodeSpaceExecutionPolicy };
  scaleProfileRef: { readonly current: RuntimeScaleProfile };
  sessionStore: Pick<SessionStore, 'updateSession' | 'patchSession' | 'appendSessionMessage' | 'updateSessionMessage' | 'upsertSessionToolCall'>;
  ensureSession: () => CodeSpaceAgentSession;
  setActiveSessionId: (id: string) => void;
  setPendingDiffs: Dispatch<SetStateAction<CodeSpacePendingDiff[]>>;
  setAgentChangesets: Dispatch<SetStateAction<AgentChangeset[]>>;
  setDiffConfirmation: (value: DiffConfirmationState | null) => void;
  setActiveProjectKnowledgeGraph: (graph: KnowledgeGraphSummary | null) => void;
  setAgentMode: (mode: CodeSpaceAgentMode) => void;
  applyPendingDiff: (diff: CodeSpacePendingDiff, options?: { removeOnFailure?: boolean }) => Promise<void>;
  refreshGitStatus: (project: CodeSpaceProject) => Promise<void>;
  request: WorkspaceRequest;
}

function resolveModel(provider: ProviderSettings): string {
  if (providerUsesCustomModel(provider.provider)) return provider.customModel ?? provider.model;
  if (provider.provider === 'local') return provider.localModelName ?? '';
  return provider.model;
}

function resolveApiKey(provider: ProviderSettings): string {
  return provider.provider === 'local' ? (provider.localApiKey ?? '') : (provider.apiKey || getApiKey(provider.provider));
}

interface ActiveRun {
  lifecycle: RunLifecycle;
  abortCtrl: AbortController;
  sessionId: string;
  stopping: boolean;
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
    (args: { sessionId: string; userMessageId?: string; buildPlanPath: string | null; project: CodeSpaceProject; lifecycle: RunLifecycle }): AgentEventDeps => {
      const p = paramsRef.current;
      const { sessionStore } = p;
      return {
        sessionId: args.sessionId,
        userMessageId: args.userMessageId,
        buildPlanPath: args.buildPlanPath,
        projectId: args.project.id,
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
        refreshGitStatus: () => void paramsRef.current.refreshGitStatus(args.project),
        onRunId: (runId) => {
          lastRunIdRef.current = runId;
        },
        failRun: args.lifecycle.failRun,
        markTerminal: args.lifecycle.markTerminal,
        setPlanBuildStatus: args.lifecycle.setPlanBuildStatus,
      };
    },
    [],
  );

  const handleRunAgent = useCallback(
    async (userPrompt: string, attachments: SelectedMention[] = [], options: CodeSpacePromptOptions = {}) => {
      const p = paramsRef.current;
      // Motivation vs Logic: the left sidebar owns project selection, so every agent run resolves against the
      // same active project snapshot instead of re-deriving a potentially stale root during async hydration.
      const project = p.activeProject;
      if (!project || !project.rootPath) return;
      const { provider, sessionStore } = p;
      const requestedMode = options.modeOverride ?? p.agentMode;
      const buildPlanPath = options.buildPlanPath ?? extractBuildPlanPath(userPrompt);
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
      activeRunRef.current = { lifecycle, abortCtrl, sessionId: sessionWithPrompt.id, stopping: false };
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
              model,
              providerId: provider.provider,
              apiKey,
              endpoint: provider.provider === 'local' ? provider.localBaseUrl : provider.endpoint,
              localTemperature: provider.provider === 'local' ? provider.localTemperature : undefined,
              localContextLength: provider.provider === 'local' ? provider.localContextLength : undefined,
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
              attachments: attachments.map((mention) => ({
                kind: mention.type,
                relativePath: mention.relativePath,
                displayName: mention.displayName,
              })),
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

  // Resolve the pre-validation diff gate: confirm → run the detected validation/repair phase on the
  // applied workspace; cancel → revert every applied change. Streams the same SSE protocol as the run.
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
      sessionStore.patchSession(gate.sessionId, (current) => ({ ...current, status: decision === 'cancel' ? 'reviewing' : 'checking', updatedAt: Date.now() }));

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
      activeRunRef.current = { lifecycle, abortCtrl, sessionId: gate.sessionId, stopping: false };

      const deps = buildEventDeps({ sessionId: gate.sessionId, buildPlanPath: null, project, lifecycle });
      const state = createRunEventState(deps);

      await executeRunStream({
        lifecycle,
        deps,
        state,
        handler: handleValidationEvent,
        signal: abortCtrl.signal,
        // Resuming would replay the whole run from the start (this stream carries no event ids), which
        // would re-apply the earlier phases; validation is short, so a drop is reported instead.
        getRunId: () => null,
        readError: readAgentErrorResponse,
        labels: VALIDATION_STREAM_LABELS,
        openInitial: (signal) =>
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
            }),
            signal,
          }),
        openResume: () => Promise.reject(new Error('Validation streams cannot be resumed.')),
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buildEventDeps],
  );

  const handleSteer = useCallback(async (text: string, mode: 'queue' | 'steer' | 'interrupt' = 'queue'): Promise<RequestOutcome> => {
    const runId = lastRunIdRef.current;
    if (!runId) return { ok: false, error: 'The run has not started yet, so your message could not be delivered.' };
    return sendSteerRequest(runId, text, mode, paramsRef.current.request);
  }, []);

  /** Stop: ask the server to cancel, then stop reading, then record 'cancelled' (not blocked/failed). */
  const handleCancelRun = useCallback(async () => {
    const active = activeRunRef.current;
    if (!active) {
      setAgentRunning(false);
      return;
    }
    if (active.stopping) return;
    active.stopping = true;
    active.lifecycle.markCancelledByUser();
    const runId = lastRunIdRef.current;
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
  }, []);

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
    handleCancelRun,
    restoreRunCheckpoint,
  };
}
