import { vi } from 'vitest';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { FrameScheduler } from '@/lib/code-space/client/frameCoalescer';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';
import { createRunEventState, type AgentEventDeps } from '../../workspace/agentEvents';
import { createRunLifecycle } from '../../workspace/runLifecycle';
import { createSession } from '../../workspace/helpers';

export function manualScheduler() {
  const queue: Array<() => void> = [];
  const scheduler: FrameScheduler = {
    schedule(cb) {
      queue.push(cb);
      return () => {
        const i = queue.indexOf(cb);
        if (i >= 0) queue.splice(i, 1);
      };
    },
  };
  return { scheduler, frame: () => queue.splice(0).forEach((cb) => cb()) };
}

export function sse(events: Array<{ id?: string; data: unknown }>, opts: { failAfter?: boolean; hang?: boolean } = {}): Response {
  const encoder = new TextEncoder();
  const queue = events.map((e) => `${e.id ? `id: ${e.id}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next !== undefined) controller.enqueue(encoder.encode(next));
      else if (opts.failAfter) controller.error(new Error('network down'));
      else if (!opts.hang) controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

export function structured(type: string, payload: unknown, extra: Record<string, unknown> = {}) {
  return { type: 'structured_event', event: { id: `e:${type}`, type, payload, createdAt: 1, ...extra } };
}

export function makeEnv(overrides: { buildPlanPath?: string | null; session?: CodeSpaceAgentSession } = {}) {
  let session: CodeSpaceAgentSession = overrides.session ?? createSession('p1');
  const patchSessionSpy = vi.fn();
  const patchSession: AgentEventDeps['patchSession'] = (_id, updater) => {
    patchSessionSpy();
    session = updater(session);
  };
  const appendSessionMessage: AgentEventDeps['appendSessionMessage'] = (_id, message) => {
    session = { ...session, messages: [...session.messages, message] };
  };
  const updateSessionMessage: AgentEventDeps['updateSessionMessage'] = (_id, messageId, updater) => {
    session = { ...session, messages: session.messages.map((m) => (m.id === messageId ? updater(m) : m)) };
  };
  const refs = {
    token: { current: 'run:1' as string | null },
    sessionId: { current: session.id as string | null },
    abort: { current: null as AbortController | null },
  };
  const abortCtrl = new AbortController();
  refs.abort.current = abortCtrl;
  const running: boolean[] = [];
  const connections: unknown[] = [];
  const lifecycle = createRunLifecycle({
    token: 'run:1',
    sessionId: session.id,
    abortCtrl,
    refs,
    setAgentRunning: (v) => running.push(v),
    setConnection: (c) => connections.push(c),
    patchSession,
    appendSessionMessage,
    buildPlanPath: overrides.buildPlanPath ?? null,
  });
  let approvals: PendingToolApproval[] = [];
  let runId: string | null = null;
  const terminal: string[] = [];
  const deps: AgentEventDeps = {
    sessionId: session.id,
    userMessageId: undefined,
    buildPlanPath: overrides.buildPlanPath ?? null,
    projectId: 'p1',
    patchSession,
    appendSessionMessage,
    updateSessionMessage,
    upsertSessionToolCall: () => undefined,
    setPendingDiffs: () => undefined,
    setAgentChangesets: () => undefined,
    setDiffConfirmation: () => undefined,
    setActiveProjectKnowledgeGraph: () => undefined,
    setAgentMode: () => undefined,
    setPendingApprovals: (u) => {
      approvals = typeof u === 'function' ? u(approvals) : u;
    },
    appendTerminal: (chunk) => terminal.push(chunk),
    applyPendingDiff: () => undefined,
    shouldAutoApplyDiff: () => false,
    refreshGitStatus: () => undefined,
    onRunId: (id) => {
      runId = id;
    },
    failRun: lifecycle.failRun,
    markTerminal: lifecycle.markTerminal,
    setPlanBuildStatus: lifecycle.setPlanBuildStatus,
  };
  const sched = manualScheduler();
  const state = createRunEventState(deps, sched.scheduler);
  return {
    lifecycle,
    deps,
    state,
    sched,
    refs,
    running,
    connections,
    abortCtrl,
    patchSessionSpy,
    getSession: () => session,
    getRunId: () => runId,
    terminal,
    getApprovals: () => approvals,
  };
}


/** A raw stored event as the resume endpoint streams it (the client wraps it as structured_event). */
export function storedEvent(type: string, payload: unknown, extra: Record<string, unknown> = {}) {
  return { id: `e:${type}:${String(extra.sequence ?? '')}`, type, payload, createdAt: 1, ...extra };
}
