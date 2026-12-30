/**
 * Folds a run's stored `workflow.*` events into what the conversation card shows. It is pure and reads only the events, so
 * a page rebuilt after a reload shows the same card the live page did.
 */

export interface WorkflowEventLike {
  id: string;
  type: string;
  payload: unknown;
  createdAt: number;
}

export type WorkflowStepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'stopped';

export interface WorkflowStepView {
  id: string;
  state: WorkflowStepState;
  /** For a step that runs once per item: how many of its items are done, and how many there are. */
  items?: { done: number; total: number };
  /** The failure reason, cut to one sentence. Set only when the step failed. */
  reason?: string;
  startedAt?: number;
  /** What the step made, in one sentence, when the run recorded it. */
  made?: string;
  /** The model the step ran on, when the run recorded it. Shown only when present. */
  model?: string;
  /** A command waiting for the person's OK: the command as shown, and the step to name in Approve. */
  waitingCommand?: string;
  /** Set while a repair runs after a failed check: the check's reason, in one sentence. */
  retrying?: string;
  /** A failed check's last lines of output, so the person sees what it printed. */
  checkOutput?: string[];
}

export type WorkflowRunStatus = 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'paused_limit' | 'refused' | 'interrupted';

export interface WorkflowRunView {
  runId: string;
  workflow: string;
  status: WorkflowRunStatus;
  steps: WorkflowStepView[];
  /** The step that is running now, if any. */
  current?: string;
  /** The first step that is not finished, which is where Resume goes on from. */
  resumeFrom?: string;
  startedAt: number;
  endedAt?: number;
  /** A model limit wait: how long, and why, in one sentence. */
  /** A model limit wait, with the reason in plain words. `kind` is set for a model no key can call just now. */
  waiting?: { ms: number; detail: string; kind?: 'model_missing'; model?: string; long?: boolean };
  /** The first failed step, named with its reason, for the card's one-line failure note. */
  failure?: { step: string; reason: string };
  merged: string[];
  held: Array<{ node: string; branch: string; reason: string }>;
  summary?: string;
  /** Helper steps that finished in this run (a run with two or more can be saved as a workflow). */
  finishedHelpers: number;
}

const WORKFLOW_TYPES = new Set(['workflow.started', 'workflow.step', 'workflow.waiting', 'workflow.finished']);

/** The first line of a model no key can call just now: which model, and whether it has been missing for six hours. */
function missingModelLine(model: string | undefined, long: boolean): string {
  const name = model ? `The model ${model}` : 'The model';
  return long ? `${name} has not been available for six hours.` : `${name} is not available just now.`;
}

function firstSentence(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const end = clean.search(/[.!?](\s|$)/);
  const cut = end >= 0 ? clean.slice(0, end + 1) : clean;
  return cut.length > 180 ? `${cut.slice(0, 177)}…` : cut;
}

/** Node ids are a step id, or `step.N` for one item of a per-item step. */
export function stepOfNode(node: string): string {
  return node.replace(/\.\d+$/, '');
}

interface Parsed {
  runId: string;
  workflow: string;
  type: string;
  payload: Record<string, unknown>;
  createdAt: number;
  id: string;
}

function parse(event: WorkflowEventLike): Parsed | null {
  if (!WORKFLOW_TYPES.has(event.type)) return null;
  const payload = (event.payload && typeof event.payload === 'object' ? event.payload : {}) as Record<string, unknown>;
  const runId = typeof payload.workflowRunId === 'string' ? payload.workflowRunId : '';
  if (!runId) return null;
  return { runId, workflow: typeof payload.workflow === 'string' ? payload.workflow : 'workflow', type: event.type, payload, createdAt: event.createdAt, id: event.id };
}

/** One card per run, in the order the runs started. `live` is false when the session is no longer running. */
export function foldWorkflowRuns(events: WorkflowEventLike[], options: { live: boolean }): WorkflowRunView[] {
  const seen = new Set<string>();
  const byRun = new Map<string, Parsed[]>();
  for (const event of events) {
    const parsed = parse(event);
    if (!parsed || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    const list = byRun.get(parsed.runId) ?? [];
    list.push(parsed);
    byRun.set(parsed.runId, list);
  }
  const runs: WorkflowRunView[] = [];
  for (const [runId, list] of byRun) {
    list.sort((a, b) => a.createdAt - b.createdAt);
    const started = list.find((item) => item.type === 'workflow.started');
    const declared = Array.isArray(started?.payload.steps) ? (started!.payload.steps as Array<{ id: string }>).map((step) => step.id) : [];
    const nodeStates = new Map<string, Map<string, { state: string; detail?: string; at?: number; model?: string; command?: string; lines?: string[] }>>();
    const order: string[] = [...declared];
    let waiting: WorkflowRunView['waiting'];
    let finished: Parsed | undefined;
    for (const item of list) {
      if (item.type === 'workflow.waiting') {
        const missing = item.payload.kind === 'model_missing';
        waiting = {
          ms: Number(item.payload.ms ?? 0),
          detail: missing ? missingModelLine(typeof item.payload.model === 'string' ? item.payload.model : undefined, item.payload.long === true) : firstSentence(String(item.payload.detail ?? 'Waiting for a model limit to reset.')),
          ...(missing ? { kind: 'model_missing' as const, long: item.payload.long === true } : {}),
          ...(typeof item.payload.model === 'string' ? { model: item.payload.model } : {}),
        };
      } else if (item.type === 'workflow.finished') {
        finished = item;
        waiting = undefined;
      } else if (item.type === 'workflow.step') {
        const node = String(item.payload.node ?? '');
        const step = stepOfNode(node);
        if (!order.includes(step)) order.push(step);
        const map = nodeStates.get(step) ?? new Map();
        map.set(node, { ...(Array.isArray(item.payload.lines) ? { lines: item.payload.lines.map(String) } : {}), state: String(item.payload.state ?? ''), detail: typeof item.payload.detail === 'string' ? item.payload.detail : undefined, at: Number(item.payload.at ?? item.createdAt), model: typeof item.payload.model === 'string' ? item.payload.model : undefined, command: typeof item.payload.command === 'string' ? item.payload.command : undefined });
        nodeStates.set(step, map);
        waiting = undefined;
      }
    }

    const steps: WorkflowStepView[] = order.map((id) => {
      const nodes = [...(nodeStates.get(id)?.entries() ?? [])];
      const states = nodes.map(([, value]) => value.state);
      const failedNode = nodes.find(([, value]) => value.state === 'failed');
      const total = nodes.filter(([name]) => name !== id).length;
      const doneItems = nodes.filter(([name, value]) => name !== id && (value.state === 'done' || value.state === 'reused')).length;
      let state: WorkflowStepState = 'pending';
      if (failedNode) state = 'failed';
      else if (states.some((value) => value === 'running' || value === 'retrying')) state = 'running';
      else if (states.some((value) => value === 'stopped')) state = 'stopped';
      else if (states.length && states.every((value) => value === 'done' || value === 'reused')) state = 'done';
      else if (states.some((value) => value === 'skipped')) state = 'skipped';
      const startedAt = nodes.reduce<number | undefined>((best, [, value]) => (value.at !== undefined && (best === undefined || value.at < best) ? value.at : best), undefined);
      const doneDetail = nodes.map(([, value]) => value.detail).find((detail) => typeof detail === 'string' && detail.length > 0 && state === 'done');
      const model = nodes.map(([, value]) => value.model).find((item) => typeof item === 'string' && item.length > 0);
      const waitingCommand = nodes.map(([, value]) => value.command).find((item) => typeof item === 'string' && item.length > 0);
      const retryingNode = nodes.find(([, value]) => value.state === 'retrying');
      return {
        id,
        state,
        ...(total > 0 ? { items: { done: doneItems, total } } : {}),
        ...(failedNode ? { reason: firstSentence(failedNode[1].detail ?? 'This step failed.') } : {}),
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(doneDetail ? { made: firstSentence(doneDetail) } : {}),
        ...(model ? { model } : {}),
        ...(state === 'stopped' && waitingCommand ? { waitingCommand } : {}),
        // A check failed and a repair is running: the step says so, and why, until the repair reports.
        ...(failedNode && failedNode[1].lines?.length ? { checkOutput: failedNode[1].lines.slice(-4) } : {}),
        ...(state === 'running' && retryingNode ? { retrying: firstSentence(retryingNode[1].detail ?? 'The check failed, so it is trying again.') } : {}),
      };
    });

    const endPayload = finished?.payload ?? {};
    const status: WorkflowRunStatus = finished
      ? (String(endPayload.status) as WorkflowRunStatus)
      : !options.live
        ? 'interrupted'
        : waiting
          ? 'waiting'
          : 'running';
    // A run that is no longer live cannot have a step running: the step that was going when it stopped is stopped.
    const live = status === 'running' || status === 'waiting';
    if (!live) for (const step of steps) if (step.state === 'running') step.state = 'stopped';
    const current = steps.find((step) => step.state === 'running')?.id;
    const resumeFrom = steps.find((step) => step.state !== 'done')?.id;
    const failure = steps.find((step) => step.state === 'failed');
    // A step reused from an earlier try is finished too: the card says so, and the run can be saved from it.
    const helpersDone = steps.filter((step) => step.state === 'done').length;
    runs.push({
      runId,
      workflow: started?.workflow ?? list[0]!.workflow,
      status,
      steps,
      ...(current ? { current } : {}),
      ...(resumeFrom && status !== 'done' ? { resumeFrom } : {}),
      startedAt: started?.createdAt ?? list[0]!.createdAt,
      ...(finished ? { endedAt: finished.createdAt } : {}),
      ...(waiting ? { waiting } : {}),
      ...(failure && failure.reason ? { failure: { step: failure.id, reason: failure.reason } } : {}),
      merged: Array.isArray(endPayload.merged) ? (endPayload.merged as string[]) : [],
      held: Array.isArray(endPayload.held) ? (endPayload.held as WorkflowRunView['held']) : [],
      ...(typeof endPayload.summary === 'string' ? { summary: endPayload.summary } : {}),
      finishedHelpers: helpersDone,
    });
  }
  return runs;
}

/**
 * What the person reads when a run was cut off by a restart. A workflow run is resumed from its card, so the banner says so;
 * an ordinary run is started again by sending the task.
 */
export function interruptedMessage(events: WorkflowEventLike[]): string {
  const isWorkflow = events.some((item) => item.type.startsWith('workflow.'));
  return isWorkflow
    ? 'The workflow was interrupted (the server restarted before it finished). Resume to carry on from the first step that is not finished.'
    : 'The run ended unexpectedly (the server restarted before it finished). Send the task again to continue.';
}

