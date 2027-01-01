export type AgentEventType =
  | 'session.created'
  | 'session.updated'
  | 'run.created'
  /** A run's own copy of the project: its branch, what was linked or copied into it, and what was left behind (sessionCopy.ts). */
  | 'run.worktree'
  | 'run.worktree.ended'
  | 'run.started'
  | 'run.paused'
  | 'run.cancelled'
  | 'run.completed'
  /** The person's Good or Bad mark on a finished reply. Kept with the run, so the phone and an export see the same mark. */
  | 'reply.feedback'
  | 'run.failed'
  /** A short note for the person about the run (for example a model that is not available, said once). */
  | 'run.notice'
  | 'run.persistence.failed'
  /** Something only the page shows, kept so a page that joins later shows it too (pageEvents.ts). */
  | 'page.event'
  | 'message.user.created'
  | 'message.assistant.delta'
  | 'message.assistant.completed'
  | 'plan.created'
  | 'plan.updated'
  | 'todo.created'
  | 'todo.updated'
  | 'todo.completed'
  | 'context.search.started'
  | 'context.search.completed'
  | 'context.sufficiency.completed'
  | 'context.file.selected'
  | 'context.file.dropped'
  | 'tool.requested'
  | 'tool.approval.required'
  | 'tool.approval.timeout'
  | 'run.waiting_for_slot'
  | 'turn.preempted'
  | 'turn.retried'
  | 'model.turn'
  | 'model.attempt'
  | 'model.output_escalated'
  | 'tool.approved'
  | 'tool.rejected'
  | 'tool.started'
  | 'tool.stdout'
  | 'tool.stderr'
  | 'tool.completed'
  | 'tool.failed'
  | 'patch.proposed'
  | 'patch.validated'
  | 'patch.applied'
  | 'patch.rejected'
  | 'patch.failed'
  | 'file.read'
  | 'file.created'
  | 'directory.created'
  | 'file.updated'
  | 'file.long_write'
  | 'file.deleted'
  | 'file.reverted'
  | 'file.revert.failed'
  | 'git.status.updated'
  | 'git.diff.updated'
  | 'checkpoint.created'
  | 'checkpoint.restored'
  | 'snapshot.created'
  | 'snapshot.skipped'
  | 'snapshot.restored'
  | 'validation.started'
  | 'validation.completed'
  | 'validation.failed'
  | 'terminal.started'
  | 'terminal.output'
  | 'terminal.exited'
  | 'browser.preview.started'
  | 'browser.console.message'
  | 'browser.network.error'
  | 'browser.screenshot.created'
  | 'review.started'
  | 'review.comment.created'
  | 'review.completed'
  | 'subagent.plan.created'
  /** A saved workflow's run: started, each step's state, a wait for a model limit, and the end (lib/code-space/runtime/workflows). */
  | 'workflow.started'
  | 'workflow.step'
  | 'workflow.waiting'
  | 'workflow.finished'
  | 'subagent.started'
  | 'subagent.queued'
  | 'subagent.message'
  | 'subagent.completed'
  | 'subagent.progress'
  | 'subagent.reported'
  | 'subagent.reconciled'
  | 'integration.reviewed'
  | 'supervisor.verdict'
  | 'knowledge_graph.building'
  | 'knowledge_graph.ready'
  | 'knowledge_graph.failed'
  | 'command.expanded'
  | 'hooks.invalid'
  | 'hooks.not_run'
  | 'hook.feedback'
  | 'mcp.call.progress'
  /** A finish the loop did not accept, with the reason the model was given. */
  | 'completion.sent_back'
  | 'hook.stop_blocked'
  | 'hook.stop_limit'
  | 'hook.notice'
  | 'mcp.server.failed'
  | 'hook.prompt_blocked'
  | 'memory.loaded'
  | 'memory.read'
  | 'memory.update.proposed'
  | 'memory.update.applied'
  | 'memory.update.held'
  | 'artifact.created'
  | 'coworking.run.created'
  | 'coworking.phase.changed'
  | 'coworking.workgraph.persisted'
  | 'coworking.ledger.persisted'
  | 'coworking.hook.completed'
  | 'coworking.deliverable.recorded'
  | 'user.steering'
  | 'user.steering.edited'
  | 'user.steering.removed'
  | 'user.steering.undelivered'
  | 'context.compacted'
  | 'context.trimmed'
  | 'spend.updated'
  | 'goal.updated'
  | 'run.waking'
  | 'tool.parked'
  | 'job.notify';

export interface AgentEvent<TPayload = unknown> {
  id: string;
  type: AgentEventType;
  projectId?: string;
  sessionId?: string;
  runId?: string;
  payload: TPayload;
  createdAt: number;
  /** Monotonic per-run sequence assigned by the event store; used as the SSE id for resume. */
  sequence?: number;
}

export function createAgentEvent<TPayload>({
  type,
  projectId,
  sessionId,
  runId,
  payload,
  createdAt = Date.now(),
}: {
  type: AgentEventType;
  projectId?: string;
  sessionId?: string;
  runId?: string;
  payload: TPayload;
  createdAt?: number;
}): AgentEvent<TPayload> {
  return {
    id: `event:${createdAt}:${Math.random().toString(36).slice(2, 10)}`,
    type,
    projectId,
    sessionId,
    runId,
    payload,
    createdAt,
  };
}

export function encodeSseEvent(event: AgentEvent | Record<string, unknown>, id?: string): string {
  const eventId = id ?? (typeof (event as { sequence?: number }).sequence === 'number' ? String((event as { sequence: number }).sequence) : undefined);
  return `${eventId ? `id: ${eventId}\n` : ''}data: ${JSON.stringify(event)}\n\n`;
}
