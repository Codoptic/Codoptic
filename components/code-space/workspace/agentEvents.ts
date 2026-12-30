import { confirmPatchHistory } from '../agentRunFeed';
import type { Dispatch, SetStateAction } from 'react';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { CodeSpaceAgentSession, CodeSpaceMessage } from '@/lib/code-space/core';
import type { CodeSpaceAgentMode } from '@/lib/code-space/agentModes';
import { reduceToolApprovals, type PendingToolApproval } from '@/lib/code-space/toolApprovals';
import { createDeltaCoalescer, type DeltaCoalescer, type FrameScheduler } from '@/lib/code-space/client/frameCoalescer';
import { reduceRunInfo } from '@/lib/code-space/runInfo';
import { appendRunFeedEvent, appendPatchHistory } from '../agentRunFeed';
import type { CodeSpacePendingDiff } from '../diffHunks';
import { buildPendingDiffFromEvent, nowId, statusForRuntimePhase } from './helpers';
import type { AgentChangeset, DiffConfirmationState, KnowledgeGraphSummary } from './types';

type SessionPatcher = (sessionId: string, updater: (session: CodeSpaceAgentSession) => CodeSpaceAgentSession) => void;
type ToolCallInput = Partial<CodeSpaceAgentSession['toolCalls'][number]> & { id: string; name: string };

/** Everything the event handlers may touch, passed explicitly instead of closed over. */
export interface AgentEventDeps {
  sessionId: string;
  /** The user message that started this run; run.created stamps its runId for checkpoint rewind. */
  userMessageId?: string;
  buildPlanPath: string | null;
  projectId: string | null;

  patchSession: SessionPatcher;
  appendSessionMessage: (sessionId: string, message: { id: string; role: CodeSpaceMessage['role']; content: string; createdAt: number; metadata?: CodeSpaceMessage['metadata'] }) => void;
  updateSessionMessage: (sessionId: string, messageId: string, updater: (message: CodeSpaceMessage) => CodeSpaceMessage) => void;
  upsertSessionToolCall: (sessionId: string, toolCall: ToolCallInput) => void;

  setPendingDiffs: Dispatch<SetStateAction<CodeSpacePendingDiff[]>>;
  setAgentChangesets: Dispatch<SetStateAction<AgentChangeset[]>>;
  setDiffConfirmation: (value: DiffConfirmationState | null) => void;
  setActiveProjectKnowledgeGraph: (graph: KnowledgeGraphSummary) => void;
  setAgentMode: (mode: CodeSpaceAgentMode) => void;
  setPendingApprovals: Dispatch<SetStateAction<PendingToolApproval[]>>;
  appendTerminal: (chunk: string) => void;
  applyPendingDiff: (diff: CodeSpacePendingDiff, options: { removeOnFailure: boolean }) => void;
  shouldAutoApplyDiff: (autoApplied: boolean | undefined) => boolean;
  refreshGitStatus: () => void;
  onRunId: (runId: string) => void;

  /** Lifecycle hooks supplied by the run lifecycle. */
  failRun: (message: string, options?: { buildFailed?: boolean; offerOwnCopy?: boolean }) => void;
  markTerminal: () => void;
  setPlanBuildStatus: (status: 'available' | 'running' | 'completed' | 'failed') => void;
}

export interface RunEventState {
  liveAssistantMessageId: string | null;
  liveReasoningMessageId: string | null;
  liveToolMessageIds: Map<string, string>;
  /** The running call of each tool name, so a tool_job event finds its call. */
  runningToolIds: Map<string, string>;
  buildValidationFailed: boolean;
  malformedCount: number;
  assistantDeltas: DeltaCoalescer;
  reasoningDeltas: DeltaCoalescer;
  /** Flush buffered text so later events are ordered after it. */
  flushDeltas: () => void;
  /** Flush and release timers at run end. */
  finish: () => void;
}

export function createRunEventState(
  deps: Pick<AgentEventDeps, 'sessionId' | 'updateSessionMessage'>,
  scheduler?: FrameScheduler,
): RunEventState {
  const state: RunEventState = {
    liveAssistantMessageId: null,
    liveReasoningMessageId: null,
    liveToolMessageIds: new Map(),
    runningToolIds: new Map(),
    buildValidationFailed: false,
    malformedCount: 0,
    assistantDeltas: createDeltaCoalescer((text) => {
      if (state.liveAssistantMessageId) appendToMessage(deps, state.liveAssistantMessageId, text);
    }, scheduler),
    reasoningDeltas: createDeltaCoalescer((text) => {
      if (state.liveReasoningMessageId) appendToMessage(deps, state.liveReasoningMessageId, text);
    }, scheduler),
    flushDeltas: () => {
      state.assistantDeltas.flush();
      state.reasoningDeltas.flush();
    },
    finish: () => state.flushDeltas(),
  };
  return state;
}

function appendToMessage(deps: Pick<AgentEventDeps, 'sessionId' | 'updateSessionMessage'>, messageId: string, text: string) {
  deps.updateSessionMessage(deps.sessionId, messageId, (message) => ({ ...message, content: `${message.content}${text}` }));
}

export function stringifyPreview(value: unknown): string {
  try {
    const serialized = JSON.stringify(value, null, 1);
    return serialized.length > 240 ? `${serialized.slice(0, 240)}…` : serialized;
  } catch {
    return String(value);
  }
}

/** Token-level events never produce feed entries; skipping them avoids a whole-session clone per token. */
function isDeltaEvent(event: AgentSSEEvent): boolean {
  return event.type === 'text_delta' || event.type === 'agent_reasoning_delta';
}

/** The run waits for a free slot after an approval (set), until its tool starts or the run ends (cleared). Other events leave it. */
function slotWaitAfter(event: AgentSSEEvent, current: boolean | undefined): boolean | undefined {
  if (event.type === 'structured_event') {
    const type = event.event.type;
    if (type === 'run.waiting_for_slot') return true;
    if (type === 'run.completed' || type === 'run.failed' || type === 'run.cancelled') return undefined;
    return current;
  }
  if (event.type === 'tool_start' || event.type === 'tool_result' || event.type === 'agent_done' || event.type === 'agent_error') return undefined;
  return current;
}

/**
 * The queued messages after this event. A message the server queues is echoed with its id, text and mode, so a page that was
 * reloaded mid-run rebuilds its list from the replay; one the page already holds (it recorded the id from its own request) is not
 * added twice. An edit or a removal updates the entry, delivery drops the messages the agent read, and the list ends with the run.
 */
function queueAfter(event: AgentSSEEvent, current: CodeSpaceAgentSession['queuedMessages']): CodeSpaceAgentSession['queuedMessages'] {
  if (event.type === 'agent_done' || event.type === 'agent_error') return undefined;
  if (event.type !== 'structured_event') return current;
  const type = event.event.type;
  if (type === 'run.completed' || type === 'run.failed' || type === 'run.cancelled') return undefined;
  const payload = event.event.payload as { id?: unknown; text?: unknown; mode?: unknown; messages?: Array<{ id?: unknown }> } | undefined;
  const queue = current ?? [];
  if (type === 'user.steering.edited') {
    if (typeof payload?.id !== 'string' || typeof payload.text !== 'string') return current;
    const text = payload.text;
    return queue.some((item) => item.id === payload.id) ? queue.map((item) => (item.id === payload.id ? { ...item, text } : item)) : current;
  }
  if (type === 'user.steering.removed') {
    if (typeof payload?.id !== 'string') return current;
    const rest = queue.filter((item) => item.id !== payload.id);
    return rest.length ? rest : undefined;
  }
  if (type !== 'user.steering') return current;
  // Delivery names the messages it gave the agent.
  if (Array.isArray(payload?.messages)) {
    const ids = new Set(payload.messages.map((item) => item.id));
    const rest = queue.filter((item) => !ids.has(item.id));
    return rest.length ? rest : undefined;
  }
  // The echo of a message the server queued: a "queue" message the agent has not read yet belongs in the list.
  if (payload?.mode === 'queue' && typeof payload.id === 'string' && typeof payload.text === 'string' && !queue.some((item) => item.id === payload.id)) {
    return [...queue, { id: payload.id, text: payload.text }];
  }
  return current;
}

/** A saved workflow's events, once each (a replay after a reload repeats them), capped so a long session stays small. */
const WORKFLOW_EVENT_CAP = 2000;
function appendWorkflowEvent(current: CodeSpaceAgentSession['workflowEvents'], event: AgentSSEEvent): CodeSpaceAgentSession['workflowEvents'] {
  if (event.type !== 'structured_event' || !event.event.type.startsWith('workflow.')) return current;
  const list = current ?? [];
  if (list.some((item) => item.id === event.event.id)) return current;
  const next = [...list, { id: event.event.id, type: event.event.type, payload: event.event.payload, createdAt: event.event.createdAt }];
  return next.length > WORKFLOW_EVENT_CAP ? next.slice(next.length - WORKFLOW_EVENT_CAP) : next;
}

function recordFeed(deps: AgentEventDeps, event: AgentSSEEvent) {
  if (isDeltaEvent(event)) return;
  deps.patchSession(deps.sessionId, (current) => ({
    ...current,
    waitingForSlot: slotWaitAfter(event, current.waitingForSlot),
    queuedMessages: queueAfter(event, current.queuedMessages),
    runFeed: appendRunFeedEvent(current.runFeed ?? [], event),
    workflowEvents: appendWorkflowEvent(current.workflowEvents, event),
    patchHistory: appendPatchHistory(current.patchHistory ?? [], event),
    runInfo: event.type === 'structured_event' ? reduceRunInfo(current.runInfo, event.event) : current.runInfo,
    coverageLedger: event.type === 'coverage_updated' ? event.contract : current.coverageLedger,
    updatedAt: Date.now(),
  }));
}

function pushDelta(
  deps: AgentEventDeps,
  state: RunEventState,
  kind: 'assistant' | 'reasoning',
  delta: string,
  newMessage = false,
) {
  const idKey = kind === 'assistant' ? 'liveAssistantMessageId' : 'liveReasoningMessageId';
  if (newMessage && state[idKey]) {
    // Each model turn is its own message, in order with the tool calls around it.
    state.flushDeltas();
    state[idKey] = null;
    state.liveReasoningMessageId = null;
  }
  if (!state[idKey]) {
    // Create the message synchronously so it keeps its place ahead of later tool/system messages.
    const id = nowId('msg');
    state[idKey] = id;
    deps.appendSessionMessage(deps.sessionId, { id, role: kind, content: delta, createdAt: Date.now() });
    return;
  }
  (kind === 'assistant' ? state.assistantDeltas : state.reasoningDeltas).push(delta);
}

/** One message's full text from the run's log. A page that already shows part of it, or all of it, keeps one copy. */
function showWholeMessage(deps: AgentEventDeps, state: RunEventState, text: string) {
  state.flushDeltas();
  deps.patchSession(deps.sessionId, (current) => {
    const asked = current.messages.findLastIndex((message) => message.role === 'user' && !message.metadata?.steered);
    const said = current.messages.slice(asked + 1).filter((message) => message.role === 'assistant');
    if (said.some((message) => message.content === text)) return current;
    const last = said.at(-1);
    const messages = last?.content.trim() && text.startsWith(last.content)
      ? current.messages.map((message) => (message.id === last.id ? { ...message, content: text } : message))
      : [...current.messages, { id: nowId('msg'), role: 'assistant' as const, content: text, createdAt: Date.now() }];
    return { ...current, messages, updatedAt: Date.now() };
  });
}

function applyFinalSummary(deps: AgentEventDeps, state: RunEventState, summary: string, followUps?: string[]) {
  if (!summary) return;
  const next = followUps?.length ? { followUps } : null;
  if (!state.liveAssistantMessageId) {
    deps.appendSessionMessage(deps.sessionId, { id: nowId('msg'), role: 'assistant', content: summary, createdAt: Date.now(), ...(next ? { metadata: next } : {}) });
  } else {
    deps.updateSessionMessage(deps.sessionId, state.liveAssistantMessageId, (message) => ({ ...message, content: summary, ...(next ? { metadata: { ...message.metadata, ...next } } : {}) }));
  }
}

export function applyValidationResult(
  deps: Pick<AgentEventDeps, 'patchSession' | 'sessionId'>,
  event: Extract<AgentSSEEvent, { type: 'validation_result' }>,
) {
  deps.patchSession(deps.sessionId, (current) => ({
    ...current,
    verificationResults: [
      ...current.verificationResults.filter((result) => result.id !== event.id),
      { id: event.id, command: event.command, status: event.status, output: event.output },
    ],
    updatedAt: Date.now(),
  }));
}

const RUNTIME_STATUSES = ['verified', 'needs_review', 'failed', 'cancelled'] as const;

// Statuses that mean "a run is still going" for a session; shared with the reattach selection.
export const IN_FLIGHT_SESSION_STATUSES: ReadonlyArray<CodeSpaceAgentSession['status']> = ['running', 'planning', 'applying', 'reviewing', 'checking'];

function applyRunCompleted(deps: Pick<AgentEventDeps, 'patchSession' | 'sessionId'>, payload: { status?: string; phase?: string }) {
  deps.patchSession(deps.sessionId, (current) => {
    // A completed run must never leave an in-flight status behind (that is the stale "running" badge
    // after a reload), so an unrecognised completion status settles to 'finalized'.
    const settled: CodeSpaceAgentSession['status'] =
      payload.status === 'verified'
        ? 'verified'
        : payload.status === 'needs_review'
          ? 'needs_review'
          : payload.status === 'failed'
            ? 'blocked'
            : payload.status === 'cancelled'
              ? 'cancelled'
              : IN_FLIGHT_SESSION_STATUSES.includes(current.status) || current.runtimeStatus === 'running'
                ? 'finalized'
                : current.status;
    return {
      ...current,
      runtimePhase: payload.phase ?? current.runtimePhase,
      runtimeStatus: (RUNTIME_STATUSES as readonly string[]).includes(payload.status ?? '')
        ? (payload.status as CodeSpaceAgentSession['runtimeStatus'])
        : current.runtimeStatus === 'running'
          ? undefined
          : current.runtimeStatus,
      status: settled,
      updatedAt: Date.now(),
    };
  });
}

/** The server no longer has the run a reloaded page tried to reattach to. Clears every in-flight marker. */
export function applyRunInterrupted(current: CodeSpaceAgentSession, options: { connectionLost?: boolean } = {}): CodeSpaceAgentSession {
  return {
    ...current,
    connectionLost: options.connectionLost ? true : undefined,
    status: 'interrupted',
    runtimePhase: 'interrupted',
    runtimeStatus: undefined,
    runFeed: current.runFeed?.map((entry) => (entry.status === 'running' ? { ...entry, status: 'warning' as const } : entry)),
    updatedAt: Date.now(),
  };
}

/** User cancel or server-side cancellation: a deliberate stop, not a failure. */
export function applyRunCancelled(deps: Pick<AgentEventDeps, 'patchSession' | 'sessionId'>) {
  deps.patchSession(deps.sessionId, (current) => ({
    ...current,
    status: 'cancelled',
    runtimePhase: 'cancelled',
    runtimeStatus: 'cancelled',
    updatedAt: Date.now(),
  }));
}

/**
 * A message typed during the run reaches the model between its turns, and the server says so with the messages it handed over.
 * They are added to the transcript at that point, so the chat shows why the agent changed course (QA pass 3 QA-05). The steer's own
 * id is the message id, so a replay after a reload adds nothing twice.
 */
function appendDeliveredSteers(deps: AgentEventDeps, payload: { messages?: Array<{ id?: unknown; text?: unknown; createdAt?: unknown }> } | undefined) {
  if (!Array.isArray(payload?.messages)) return;
  const fresh = payload.messages.filter((item): item is { id: string; text: string; createdAt?: number } => typeof item?.id === 'string' && typeof item.text === 'string' && item.text.trim().length > 0);
  if (!fresh.length) return;
  deps.patchSession(deps.sessionId, (current) => {
    const known = new Set(current.messages.map((message) => message.id));
    const added = fresh
      .filter((item) => !known.has(`steer:${item.id}`))
      .map((item) => ({ id: `steer:${item.id}`, role: 'user' as const, content: item.text.trim(), createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(), metadata: { steered: true } }));
    return added.length ? { ...current, messages: [...current.messages, ...added], updatedAt: Date.now() } : current;
  });
}

/**
 * Messages typed during a run that no step read (the run ended first: validation passed with no repair, or the run stopped at a
 * question). The server returns them instead of dropping them; the chat says so, so the person can send them again.
 */
function noteUndeliveredSteers(deps: AgentEventDeps, payload: { messages?: unknown } | undefined) {
  const texts = Array.isArray(payload?.messages) ? payload.messages.filter((text): text is string => typeof text === 'string' && text.trim().length > 0) : [];
  if (!texts.length) return;
  const one = texts.length === 1;
  const content = `Not delivered: the run ended before the agent read your message${one ? '' : 's'}, so ${one ? 'it was' : 'they were'} not acted on. Send ${one ? 'it' : 'them'} again as a new task:\n${texts.map((text) => `> ${text.trim()}`).join('\n')}`;
  deps.patchSession(deps.sessionId, (current) => ({
    ...current,
    messages: [...current.messages, { id: nowId('msg'), role: 'system' as const, content, createdAt: Date.now(), metadata: { notice: true } }],
    updatedAt: Date.now(),
  }));
}

function handleStructuredEvent(
  event: Extract<AgentSSEEvent, { type: 'structured_event' }>,
  deps: AgentEventDeps,
) {
  deps.setPendingApprovals((current) => reduceToolApprovals(current, event.event));
  const inner = event.event;
  if (inner.type === 'run.created') {
    if (inner.runId) deps.onRunId(inner.runId);
    if (deps.userMessageId) {
      const userMessageId = deps.userMessageId;
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        messages: current.messages.map((message) =>
          message.id === userMessageId ? { ...message, metadata: { ...(message.metadata ?? {}), runId: inner.runId } } : message,
        ),
        updatedAt: Date.now(),
      }));
    }
  } else if (inner.type === 'user.steering') {
    appendDeliveredSteers(deps, inner.payload as { messages?: Array<{ id?: unknown; text?: unknown; createdAt?: unknown }> } | undefined);
  } else if (inner.type === 'user.steering.undelivered') {
    noteUndeliveredSteers(deps, inner.payload as { messages?: unknown } | undefined);
  } else if (inner.type === 'plan.updated') {
    const payload = inner.payload as { phase?: string; state?: { status?: CodeSpaceAgentSession['runtimeStatus'] } };
    deps.patchSession(deps.sessionId, (current) => ({
      ...current,
      runtimePhase: payload.phase ?? current.runtimePhase,
      runtimeStatus: payload.state?.status ?? current.runtimeStatus,
      status: statusForRuntimePhase(payload.phase, current.status),
      updatedAt: Date.now(),
    }));
  } else if (inner.type === 'run.worktree') {
    const payload = inner.payload as { branch?: unknown } | undefined;
    if (typeof payload?.branch === 'string') {
      deps.patchSession(deps.sessionId, (current) => ({ ...current, ownCopy: true, copyBranch: payload.branch as string, copyEnd: undefined, updatedAt: Date.now() }));
    }
  } else if (inner.type === 'run.worktree.ended') {
    const payload = inner.payload as { files?: unknown; removed?: unknown; problem?: unknown } | undefined;
    const files = Array.isArray(payload?.files) ? payload.files.filter((file): file is string => typeof file === 'string') : [];
    deps.patchSession(deps.sessionId, (current) => ({
      ...current,
      copyEnd: { files, removed: payload?.removed === true, ...(typeof payload?.problem === 'string' ? { problem: payload.problem } : {}) },
      updatedAt: Date.now(),
    }));
  } else if (inner.type === 'run.completed') {
    deps.markTerminal();
    applyRunCompleted(deps, inner.payload as { status?: string; phase?: string });
  } else if (inner.type === 'run.failed') {
    // Only seen on the resume stream; the live stream also sends agent_error. failRun is idempotent.
    deps.markTerminal();
    const payload = inner.payload as { message?: string } | undefined;
    deps.failRun(payload?.message || 'The run failed.');
  } else if (inner.type === 'run.cancelled') {
    deps.markTerminal();
    applyRunCancelled(deps);
    deps.setPlanBuildStatus('available');
  } else if (inner.type === 'run.paused') {
    // Parked on a human decision: the stream has nothing more to say until someone acts.
    deps.markTerminal();
    deps.patchSession(deps.sessionId, (current) => ({ ...current, status: 'waiting_review', updatedAt: Date.now() }));
  }
}

/** Applies one agent SSE event to workspace state. Order-sensitive: call once per event, in stream order. */
export function handleAgentEvent(event: AgentSSEEvent, deps: AgentEventDeps, state: RunEventState): void {
  if (!isDeltaEvent(event)) state.flushDeltas();
  recordFeed(deps, event);

  switch (event.type) {
    case 'diff_proposed': {
      const diff = buildPendingDiffFromEvent({
        diffId: event.diffId,
        filePath: event.filePath,
        oldContent: event.oldContent,
        newContent: event.newContent,
        deleted: event.deleted,
        explanation: event.explanation,
        unifiedDiff: event.unifiedDiff,
      });
      if (deps.shouldAutoApplyDiff(event.autoApplied)) {
        deps.applyPendingDiff(diff, { removeOnFailure: true });
      } else {
        // Upsert by stable diffId: a re-proposal for the same file carries the cumulative
        // original→latest diff, so replace the prior card instead of stacking stale baselines.
        deps.setPendingDiffs((prev) => [...prev.filter((item) => item.diffId !== diff.diffId), diff]);
      }
      return;
    }
    case 'file_applied': {
      // The agent already wrote this file to disk during its loop. Do NOT re-apply;
      // just record it into the change ledger for the "Code changes" card + revert, and refresh git.
      const appliedAt = Date.now();
      const entry: AgentChangeset = {
        filePath: event.filePath,
        beforeContent: event.beforeContent,
        afterContent: event.afterContent,
        deleted: event.deleted,
        acceptedAt: appliedAt,
      };
      deps.setAgentChangesets((current) => [...current.filter((item) => item.filePath !== event.filePath), entry]);
      // Written now, so it no longer waits for a decision.
      deps.setPendingDiffs((current) => current.filter((item) => item.filePath !== event.filePath));
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        filesChanged: Array.from(new Set([...current.filesChanged, event.filePath])),
        agentChangesets: [...current.agentChangesets.filter((item) => item.filePath !== event.filePath), entry],
        updatedAt: Date.now(),
      }));
      deps.refreshGitStatus();
      return;
    }
    case 'agent_reasoning_delta':
      pushDelta(deps, state, 'reasoning', event.delta);
      return;
    case 'tool_budget_warning':
      deps.appendSessionMessage(deps.sessionId, {
        id: nowId('msg'),
        role: 'system',
        content: `⚠ Approaching tool budget (${event.used}/${event.max}). The agent will try to converge.`,
        createdAt: Date.now(),
      });
      return;
    case 'plan_markdown_created':
      deps.setAgentMode('code');
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        mode: 'code',
        planMarkdown: { filePath: event.filePath, content: event.content, createdAt: Date.now() },
        updatedAt: Date.now(),
      }));
      return;
    case 'clarifying_questions_created':
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        clarifyingQuestions: event.questions,
        clarifyingQuestionAnswers: {},
        runtimePhase: 'awaiting_clarification',
        status: 'waiting_review',
        updatedAt: Date.now(),
      }));
      return;
    case 'diff_confirmation_required':
      if (!event.awaitingConfirmation) return;
      // Pre-validation diff gate: surface the full change set and pause until the user
      // confirms (run validation) or cancels (revert). Resolved via /api/code-space/runs/validate.
      deps.setDiffConfirmation({
        sessionId: deps.sessionId,
        runId: event.runId,
        files: event.files,
        unifiedDiff: event.unifiedDiff,
        isGit: event.isGit,
        summary: event.summary,
      });
      return;
    case 'user_attachments':
      deps.patchSession(deps.sessionId, (current) => {
        const asked = current.messages.findLastIndex((message) => message.role === 'user' && !message.metadata?.steered);
        return asked === -1 ? current : { ...current, messages: current.messages.map((message, index) => (index === asked ? { ...message, metadata: { ...message.metadata, attachments: event.files } } : message)) };
      });
      return;
    case 'knowledge_graph_ready': {
      const graph: KnowledgeGraphSummary = {
        projectId: deps.projectId ?? event.projectId,
        nodeCount: event.nodeCount,
        edgeCount: event.edgeCount,
        viewUrl: event.viewUrl,
        reportPath: event.reportPath,
        createdAt: Date.now(),
      };
      deps.setActiveProjectKnowledgeGraph(graph);
      deps.patchSession(deps.sessionId, (current) => ({ ...current, knowledgeGraph: graph, updatedAt: Date.now() }));
      return;
    }
    case 'terminal_chunk': {
      deps.appendTerminal(event.chunk);
      // A command that is still running shows its latest line on its tool row, instead of a bare "Running…".
      const latest = event.toolCallId ? event.chunk.split('\n').map((line) => line.trim()).filter(Boolean).pop() : undefined;
      if (event.toolCallId && latest) {
        deps.upsertSessionToolCall(deps.sessionId, { id: event.toolCallId, name: 'run_command', status: 'running', summary: latest.slice(-160), updatedAt: Date.now() });
      }
      return;
    }
    case 'plan_created':
      deps.patchSession(deps.sessionId, (current) => ({ ...current, plan: event.items, updatedAt: Date.now() }));
      return;
    case 'todo_created':
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        todos: current.todos.some((todo) => todo.id === event.todo.id) ? current.todos : [...current.todos, event.todo],
        updatedAt: Date.now(),
      }));
      return;
    case 'todo_updated':
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        todos: current.todos.map((todo) => (todo.id === event.todoId ? { ...todo, done: event.done } : todo)),
        updatedAt: Date.now(),
      }));
      return;
    case 'validation_result':
      applyValidationResult(deps, event);
      if (deps.buildPlanPath) {
        if (event.status === 'failed') {
          state.buildValidationFailed = true;
          deps.setPlanBuildStatus('failed');
        } else if (event.status === 'passed' || event.status === 'skipped') {
          deps.setPlanBuildStatus('completed');
        }
      }
      return;
    case 'structured_event':
      handleStructuredEvent(event, deps);
      return;
    case 'tool_start': {
      const toolMessageId = nowId('msg');
      state.liveToolMessageIds.set(event.toolCallId, toolMessageId);
      deps.appendSessionMessage(deps.sessionId, {
        id: toolMessageId,
        role: 'tool',
        content: `Started ${event.tool}: ${stringifyPreview(event.input)}`,
        createdAt: Date.now(),
      });
      state.runningToolIds.set(event.tool, event.toolCallId);
      deps.upsertSessionToolCall(deps.sessionId, {
        id: event.toolCallId,
        name: event.tool,
        status: 'running',
        summary: 'Running…',
        input: event.input,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      deps.patchSession(deps.sessionId, (current) => ({ ...current, toolCallCount: current.toolCallCount + 1, updatedAt: Date.now() }));
      return;
    }
    case 'tool_result': {
      const named = !event.error && event.tool === 'session_rename' && typeof event.output === 'string'
        ? /^Named this conversation: (.+)$/.exec(event.output)?.[1]
        : undefined;
      if (named) deps.patchSession(deps.sessionId, (current) => ({ ...current, title: named, updatedAt: Date.now() }));
      const existingMessageId = state.liveToolMessageIds.get(event.toolCallId);
      const toolContent = event.error
        ? `Error in ${event.tool}: ${event.error}`
        : `Finished ${event.tool}: ${stringifyPreview(event.output)}`;
      if (existingMessageId) {
        deps.updateSessionMessage(deps.sessionId, existingMessageId, (message) => ({ ...message, content: `${message.content}\n${toolContent}` }));
      } else {
        deps.appendSessionMessage(deps.sessionId, { id: nowId('msg'), role: 'tool', content: toolContent, createdAt: Date.now() });
      }
      deps.upsertSessionToolCall(deps.sessionId, {
        id: event.toolCallId,
        name: event.tool,
        status: event.error ? 'error' : 'success',
        summary: event.error ? event.error : `Completed in ${event.durationMs}ms`,
        output: event.error ? { error: event.error } : event.output,
        error: event.error,
        durationMs: event.durationMs,
        ...(event.media ? { media: event.media } : {}),
        ...(event.undo ? { undo: event.undo } : {}),
        ...(event.saved ? { saved: event.saved } : {}),
      });
      return;
    }
    case 'tool_job': {
      const callId = state.runningToolIds.get(event.tool);
      if (callId) deps.upsertSessionToolCall(deps.sessionId, { id: callId, name: event.tool, status: 'running', summary: 'Making a picture', jobId: event.jobId });
      return;
    }
    case 'text_delta':
      if (event.whole) return showWholeMessage(deps, state, event.delta);
      pushDelta(deps, state, 'assistant', event.delta, event.newMessage);
      return;
    case 'agent_done':
      deps.markTerminal();
      applyFinalSummary(deps, state, event.summary.trim(), event.followUps);
      deps.patchSession(deps.sessionId, (current) => ({ ...current, status: 'finalized', updatedAt: Date.now() }));
      if (deps.buildPlanPath && !state.buildValidationFailed) deps.setPlanBuildStatus('completed');
      return;
    case 'agent_error':
      deps.markTerminal();
      deps.failRun(event.message, event.offerOwnCopy ? { offerOwnCopy: true } : undefined);
      deps.setPlanBuildStatus(deps.buildPlanPath ? 'failed' : 'available');
      return;
    default:
      return;
  }
}

/**
 * Validation-phase stream (after the diff gate): a narrower event set than a full run. Kept separate
 * so confirming a diff does not start rendering tool messages the original flow never showed.
 */
export function handleValidationEvent(event: AgentSSEEvent, deps: AgentEventDeps, state: RunEventState): void {
  if (!isDeltaEvent(event)) state.flushDeltas();
  recordFeed(deps, event);

  switch (event.type) {
    case 'validation_result':
      applyValidationResult(deps, event);
      return;
    case 'file_applied': {
      const appliedAt = Date.now();
      deps.setAgentChangesets((cur) => [
        ...cur.filter((item) => item.filePath !== event.filePath),
        { filePath: event.filePath, beforeContent: event.beforeContent, afterContent: event.afterContent, deleted: event.deleted, acceptedAt: appliedAt },
      ]);
      // Its proposal has been written, so its card is done.
      deps.setPendingDiffs((cur) => cur.filter((item) => item.filePath !== event.filePath));
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        filesChanged: Array.from(new Set([...current.filesChanged, event.filePath])),
        patchHistory: confirmPatchHistory(current.patchHistory, new Set([event.filePath])),
        updatedAt: Date.now(),
      }));
      deps.refreshGitStatus();
      return;
    }
    case 'supervisor_verdict':
      deps.patchSession(deps.sessionId, (current) => ({
        ...current,
        status: event.status === 'verified' ? 'verified' : 'needs_review',
        updatedAt: Date.now(),
      }));
      return;
    case 'structured_event': {
      deps.setPendingApprovals((current) => reduceToolApprovals(current, event.event));
      const inner = event.event;
      if (inner.type === 'plan.updated') {
        const payload = inner.payload as { phase?: string };
        deps.patchSession(deps.sessionId, (current) => ({ ...current, runtimePhase: payload.phase ?? current.runtimePhase, updatedAt: Date.now() }));
      } else if (inner.type === 'run.completed') {
        deps.markTerminal();
        applyRunCompleted(deps, inner.payload as { status?: string; phase?: string });
        // "Cancel and revert" ends here with the files back as they were. The diff card and the record of the applied change describe
        // a change that no longer exists, and Accept on that card would write it again (QA pass 3 QA-07).
        if ((inner.payload as { status?: string } | undefined)?.status === 'cancelled') {
          deps.setPendingDiffs(() => []);
          deps.setAgentChangesets(() => []);
        }
      } else if (inner.type === 'run.failed') {
        deps.markTerminal();
        deps.failRun((inner.payload as { message?: string } | undefined)?.message || 'The run failed.');
      } else if (inner.type === 'run.cancelled') {
        deps.markTerminal();
        applyRunCancelled(deps);
      } else if (inner.type === 'user.steering') {
        // A steer read by the repair step belongs in the chat, as it does during the main run (QA-05). This stream has its own handler,
        // so the message left the queue and was never shown (live UI bug, 20 Dec 2026).
        appendDeliveredSteers(deps, inner.payload as { messages?: Array<{ id?: unknown; text?: unknown; createdAt?: unknown }> } | undefined);
      } else if (inner.type === 'user.steering.undelivered') {
        noteUndeliveredSteers(deps, inner.payload as { messages?: unknown } | undefined);
      } else if (inner.type === 'file.reverted') {
        const payload = inner.payload as { path?: string };
        if (payload.path) {
          const reverted = payload.path;
          deps.setAgentChangesets((cur) => cur.filter((item) => item.filePath !== reverted));
        }
        deps.refreshGitStatus();
      }
      return;
    }
    case 'text_delta':
      pushDelta(deps, state, 'assistant', event.delta, event.newMessage);
      return;
    case 'agent_done':
      deps.markTerminal();
      applyFinalSummary(deps, state, event.summary.trim());
      deps.patchSession(deps.sessionId, (current) => ({ ...current, status: 'finalized', updatedAt: Date.now() }));
      deps.refreshGitStatus();
      return;
    case 'agent_error':
      deps.markTerminal();
      deps.failRun(event.message, event.offerOwnCopy ? { offerOwnCopy: true } : undefined);
      return;
    default:
      return;
  }
}

/**
 * The resume endpoint streams raw stored AgentEvents; the live POST stream wraps them as
 * `structured_event`. Normalise so one handler serves both.
 */
export function normalizeStreamPayload(data: unknown, source: 'initial' | 'resume'): AgentSSEEvent | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as { type?: unknown };
  if (typeof record.type !== 'string') return null;
  if (source === 'resume') {
    if (record.type === 'page.event') return (data as { payload?: AgentSSEEvent | null }).payload ?? null;
    // The live stream already sends each chunk as `terminal_chunk`. What a reloaded or reattached page has is only the stored
    // copy, so on the resume stream that copy becomes the terminal text (QA: live output was lost on reattach).
    if (record.type === 'terminal.output') {
      const payload = (data as { payload?: { chunk?: unknown; stream?: unknown; command?: unknown; toolCallId?: unknown } | null }).payload;
      if (payload && typeof payload.chunk === 'string' && (payload.stream === 'stdout' || payload.stream === 'stderr')) {
        return {
          type: 'terminal_chunk',
          chunk: payload.chunk,
          stream: payload.stream,
          ...(typeof payload.command === 'string' ? { command: payload.command } : {}),
          ...(typeof payload.toolCallId === 'string' ? { toolCallId: payload.toolCallId } : {}),
        };
      }
    }
    return { type: 'structured_event', event: data as Extract<AgentSSEEvent, { type: 'structured_event' }>['event'] };
  }
  return data as AgentSSEEvent;
}
