import type { AgentEventType } from '../events';
import type { SubagentResult, SubagentSpawnRequest } from '../subagentRunner';
import { runWorkflowToEnd, type WorkflowEvent } from './workflowEngine';
import type { WorkflowRunCall } from './workflowChat';
import { loadRun, newRunId, saveRun, type RunStatus } from './workflowStore';

/**
 * Runs a workflow for a chat run. The steps go through the run's own helper runner, and every step, wait and the end are
 * written to the run's event log as `workflow.*` events, so the conversation card is rebuilt from them after a reload.
 */

export interface WorkflowTurnDeps {
  projectRoot: string;
  runsDir: string;
  spawn: (request: SubagentSpawnRequest) => Promise<SubagentResult>;
  emitRuntime: (type: AgentEventType, payload: unknown) => Promise<void>;
  signal?: AbortSignal;
  /** The conversation the run was started in. Kept on the run record so Needs you can open it. */
  sessionId?: string;
  /** The model the person chose for this run. A finished step saved on another model runs again on resume. */
  model?: string;
  /** For tests: a fixed run id, and a sleep that does not wait. */
  newId?: () => string;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface WorkflowTurnResult {
  runId: string;
  status: RunStatus | 'refused';
  summary: string;
  merged: string[];
  held: Array<{ node: string; branch: string; reason: string }>;
  files: string[];
  /** The failure's reason, when the run failed or was paused by a limit. */
  reason?: string;
}

const SYMBOL: Record<string, string> = { done: 'done', reused: 'done (kept from before)', running: 'running', retrying: 'retrying', failed: 'failed', skipped: 'not run', stopped: 'stopped', pending: 'waiting' };

export async function runWorkflowTurn(call: WorkflowRunCall, deps: WorkflowTurnDeps): Promise<WorkflowTurnResult> {
  const runId = call.resume ?? (deps.newId ?? newRunId)();
  // Events are written in order: each one waits for the one before it, so the card never shows a step ahead of its start.
  let chain = Promise.resolve();
  const send = (type: AgentEventType, payload: Record<string, unknown>) => {
    chain = chain.then(() => deps.emitRuntime(type, { workflowRunId: runId, workflow: call.workflow.name, ...payload }));
    return chain;
  };
  await send('workflow.started', {
    resumed: call.resume !== undefined,
    rerunFrom: call.rerunFrom ?? null,
    steps: call.workflow.workflow.steps.map((step) => ({ id: step.id, needs: step.needs, ...(step.each ? { each: step.each } : {}), mode: step.mode })),
  });
  // The run record is written when the engine starts; the conversation is added to it then, once, so a restart still knows where the run was.
  let attached = false;
  const attachSession = () => {
    if (attached || !deps.sessionId) return;
    const loaded = loadRun(deps.runsDir, runId);
    if (!loaded) return;
    attached = true;
    saveRun(deps.runsDir, { ...loaded.run, sessionId: deps.sessionId });
  };
  const onEvent = (event: WorkflowEvent) => {
    attachSession();
    send('workflow.step', { node: event.node, step: event.node.replace(/\.\d+$/, ''), state: event.state, ...(event.detail ? { detail: event.detail } : {}), ...(event.command ? { command: event.command } : {}), ...(event.lines ? { lines: event.lines } : {}), ...(event.approve ? { approve: event.approve } : {}), ...(event.model ? { model: event.model } : {}), at: Date.now() });
  };
  const outcome = await runWorkflowToEnd(
    {
      workflow: call.workflow.workflow,
      inputs: call.inputs,
      // The engine pauses on a limit and resumes by itself, so a step's helper reports it instead of waiting.
      runner: { spawn: (request) => deps.spawn({ ...request, endOnOutage: true }) },
      runsDir: deps.runsDir,
      ...(deps.model !== undefined ? { model: deps.model } : {}),
      runId,
      ...(call.resume !== undefined ? { resume: call.resume } : {}),
      ...(call.rerunFrom !== undefined ? { rerunFrom: call.rerunFrom } : {}),
      ...(call.approved?.length ? { approved: call.approved } : {}),
      signal: deps.signal,
      projectRoot: deps.projectRoot,
      onEvent,
    },
    {
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      onWait: (ms, info) => {
        if (info?.kind === 'model_missing') {
          const detail = info.long
            ? `The model ${info.model ?? 'it chose'} has not been available for six hours. The run keeps trying hourly.`
            : `The model ${info.model ?? 'it chose'} is not available just now. The run tries again in ${Math.round(ms / 60_000)} minutes.`;
          void send('workflow.waiting', { ms, kind: 'model_missing', ...(info.model ? { model: info.model } : {}), detail });
          return;
        }
        void send('workflow.waiting', { ms, detail: `A model limit is in place. Waiting ${Math.ceil(ms / 1000)} seconds, then this run continues by itself.` });
      },
      onLongOutage: (info) => {
        void send('workflow.waiting', { ms: 60 * 60_000, kind: 'model_missing', ...(info.model ? { model: info.model } : {}), long: true, detail: `The model ${info.model ?? 'it chose'} has not been available for six hours. The run keeps trying hourly.` });
      },
    },
  );
  // What the run still waits for, and its conversation, are kept on the record: Needs you and a restart read them from there.
  const finishedRecord = loadRun(deps.runsDir, runId);
  if (finishedRecord) saveRun(deps.runsDir, { ...finishedRecord.run, approvals: outcome.approvals ?? [], ...(deps.sessionId ? { sessionId: deps.sessionId } : {}) });
  const merged = outcome.merge?.merged ?? [];
  const held = outcome.merge?.held ?? [];
  const lines = outcome.nodes.map((node) => `- ${node.node}: ${SYMBOL[node.state] ?? node.state}${node.detail ? ` (${node.detail})` : ''}`);
  const endNote = outcome.status === 'paused_limit' ? `Paused by a model limit. Send /${call.workflow.name} run=${runId} to go on.` : outcome.status === 'stopped' ? `Stopped. Send /${call.workflow.name} run=${runId} to go on from the first step not finished.` : `Run id: ${runId}.`;
  const summary = [`Workflow /${call.workflow.name}: ${outcome.status}.`, ...lines, ...(merged.length ? [`Merged into the project: ${merged.join(', ')}.`] : []), ...held.map((item) => `Held, not merged: ${item.node} (${item.branch}): ${item.reason}`), endNote].join('\n');
  await send('workflow.finished', { status: outcome.status, merged, held, ran: outcome.ran, reused: outcome.reused, summary });
  await chain;
  const files = outcome.merge?.files ?? [];
  const reason = outcome.status === 'failed' ? lines.find((line) => line.includes(': failed')) ?? 'A step failed.' : outcome.status === 'paused_limit' ? 'Paused by a model limit.' : undefined;
  return { runId, status: outcome.status, summary, merged, held, files, ...(reason ? { reason } : {}) };
}

/**
 * The whole of a workflow chat run: the steps, then the same end a model run gives (run.completed or run.cancelled, and the
 * final message). Nothing reaches the model.
 */
export async function runWorkflowForChat(
  call: WorkflowRunCall,
  deps: WorkflowTurnDeps & { emit: (event: { type: 'agent_done'; summary: string; filesChanged: string[] }) => unknown },
): Promise<WorkflowTurnResult> {
  const result = await runWorkflowTurn(call, deps);
  // The run ends the way its status says: a failed or paused run is not completed, and the files merged are its changes.
  if (result.status === 'done') {
    await deps.emitRuntime('run.completed', { status: 'needs_review', phase: 'needs_review', summary: result.summary, filesChanged: result.files });
  } else if (result.status === 'stopped') {
    await deps.emitRuntime('run.cancelled', { status: 'cancelled', reason: 'stopped', filesChanged: result.files, summary: result.summary });
  } else {
    await deps.emitRuntime('run.failed', { message: result.reason ?? result.summary, kind: result.status === 'paused_limit' ? 'rate_limit' : undefined });
  }
  await deps.emit({ type: 'agent_done', summary: result.summary, filesChanged: result.files });
  return result;
}
