/**
 * Reads one bench attempt's metrics from its recorded frames. Pure: the live run (runTask.ts) and the offline replay
 * (replay.ts) call the same function, so a counting change shows up as a replay mismatch with no model call.
 */
import type { ProviderFailureKind } from '../../lib/agent/providers/retry';
import { isAskTool, isEditTool, toolFailure } from './classify';

/** One SSE event with the client time in ms since its turn's request, and the turn it belongs to. */
export interface Frame {
  t: number;
  turn: number;
  event: { type: string; [key: string]: unknown };
}

/** Steps the runtime emits as tool events before the model's first turn; not model tool calls. */
export const INTERNAL_STEPS = new Set(['classify_task', 'load_project_rules', 'load_project_memories', 'context_graph', 'validation_strategy', 'knowledge_graph', 'build_context', 'plan_validation']);

/** Time for one attempt, split by where it went. Each part is null when the frames cannot support it (never zero). */
export interface TimeSplit {
  wallMs: number | null;
  /** Summed model.turn durations: waiting for the model. */
  modelMs: number | null;
  /** Tool start to tool result, for tools that do not ask the person. */
  toolMs: number | null;
  /** Waiting for a person: an ask tool, or an approval card until the next event. */
  personMs: number | null;
  /** Wall time left after the three above: the harness itself. */
  harnessMs: number | null;
}

export interface AttemptMetrics {
  tools: string[];
  toolCounts: Record<string, number>;
  toolErrors: number;
  /** Failures the model could retry from. Not counted as tool errors. */
  recoverableErrors: number;
  editFailures: number;
  /** Calls that change files (edit_file, create_files). */
  writeCalls: number;
  /** read_file calls that repeat an earlier identical call in the attempt. */
  repeatedReads: number;
  turns: number;
  /** The model that answered each turn, from model.turn. */
  modelsByTurn: string[];
  stop: string;
  verdict?: string;
  spend: Record<string, unknown>;
  askedUser: boolean;
  /** Turns retried after a provider outage the run recovered from. */
  outageRetries: number;
  outageKinds: ProviderFailureKind[];
  /** Set when the run ended on a provider outage (not an agent failure). */
  outage?: ProviderFailureKind;
  timeSplit: TimeSplit | null;
}

const READ_TOOLS = new Set(['read_file']);

function inner(frame: Frame): { type: string; payload: Record<string, unknown> } {
  if (frame.event.type !== 'structured_event') return { type: frame.event.type, payload: frame.event };
  const event = frame.event.event as { type?: string; payload?: Record<string, unknown> } | undefined;
  return { type: event?.type ?? '', payload: event?.payload ?? {} };
}

export function summariseFrames(frames: Frame[]): AttemptMetrics {
  const metrics: AttemptMetrics = {
    tools: [],
    toolCounts: {},
    toolErrors: 0,
    recoverableErrors: 0,
    editFailures: 0,
    writeCalls: 0,
    repeatedReads: 0,
    turns: 0,
    modelsByTurn: [],
    stop: '',
    spend: {},
    askedUser: false,
    outageRetries: 0,
    outageKinds: [],
    timeSplit: null,
  };
  const seenReads = new Set<string>();
  let currentTurn: number | undefined;
  for (const frame of frames) {
    // stop is the last turn's, as a turn that ends without a run event leaves it empty.
    if (frame.turn !== currentTurn) {
      currentTurn = frame.turn;
      metrics.stop = '';
    }
    const { event } = frame;
    if (event.type === 'tool_start') {
      const name = String(event.tool);
      if (INTERNAL_STEPS.has(name)) continue;
      metrics.tools.push(name);
      metrics.toolCounts[name] = (metrics.toolCounts[name] ?? 0) + 1;
      if (isAskTool(name)) metrics.askedUser = true;
      if (isEditTool(name)) metrics.writeCalls += 1;
      if (READ_TOOLS.has(name)) {
        const key = `${name}:${JSON.stringify(event.input ?? {})}`;
        if (seenReads.has(key)) metrics.repeatedReads += 1;
        seenReads.add(key);
      }
    } else if (event.type === 'tool_result') {
      if (INTERNAL_STEPS.has(String(event.tool))) continue;
      const failure = toolFailure(event as { error?: unknown; recoverable?: unknown });
      if (failure === 'hard') metrics.toolErrors += 1;
      if (failure === 'recoverable') metrics.recoverableErrors += 1;
      if (failure && isEditTool(String(event.tool))) metrics.editFailures += 1;
    } else if (event.type === 'structured_event') {
      const { type, payload } = inner(frame);
      if (type === 'spend.updated') metrics.spend = payload;
      if (type === 'model.turn' || type === 'model.request') metrics.turns += 1;
      if (type === 'model.turn') metrics.modelsByTurn.push(typeof payload.model === 'string' ? payload.model : 'unknown');
      if (type && /clarif|question|awaiting_user/.test(type)) metrics.askedUser = true;
      if (type === 'run.completed' || type === 'run.failed' || type === 'run.cancelled') metrics.stop = type;
      if (type === 'supervisor.verdict') {
        const status = payload.status ?? (frame.event as { status?: unknown }).status;
        if (typeof status === 'string') metrics.verdict = status;
      }
      if (type === 'turn.retried') {
        metrics.outageRetries += 1;
        if (typeof payload.kind === 'string') metrics.outageKinds.push(payload.kind as ProviderFailureKind);
      }
      if (type === 'run.failed' && typeof payload.kind === 'string') metrics.outage = payload.kind as ProviderFailureKind;
    } else if (event.type === 'agent_error') {
      metrics.stop = `agent_error: ${String(event.message).slice(0, 120)}`;
    }
  }
  // A reply that names a waiting question is a question, as the bench has always read it: the last five structured events.
  const lastStructured = frames.filter((frame) => frame.event.type === 'structured_event').slice(-5).map(inner);
  if (/awaiting|clarif/i.test(JSON.stringify(lastStructured))) metrics.askedUser = true;
  metrics.timeSplit = splitTime(frames);
  return metrics;
}

/**
 * Splits wall time by where it went, turn by turn (each turn's client clock starts at its own request). Returns null when a
 * frame has no time, or a tool started and never returned, because those parts cannot be measured honestly.
 */
export function splitTime(frames: Frame[]): TimeSplit | null {
  if (!frames.length || frames.some((frame) => !Number.isFinite(frame.t))) return null;
  let wallMs = 0;
  let modelMs = 0;
  let toolMs: number | null = 0;
  let personMs: number | null = 0;
  const byTurn = new Map<number, Frame[]>();
  for (const frame of frames) byTurn.set(frame.turn, [...(byTurn.get(frame.turn) ?? []), frame]);
  for (const turnFrames of byTurn.values()) {
    const open: Array<{ name: string; t: number; ask: boolean }> = [];
    let approvalAt: number | undefined;
    let last = 0;
    for (const frame of turnFrames) {
      last = Math.max(last, frame.t);
      if (approvalAt !== undefined) {
        // An approval card holds the run until the next event: that gap is the person's time.
        if (personMs !== null) personMs += frame.t - approvalAt;
        approvalAt = undefined;
      }
      const { event } = frame;
      if (event.type === 'tool_start' && !INTERNAL_STEPS.has(String(event.tool))) {
        open.push({ name: String(event.tool), t: frame.t, ask: isAskTool(String(event.tool)) });
      } else if (event.type === 'tool_result' && !INTERNAL_STEPS.has(String(event.tool))) {
        const index = open.findIndex((entry) => entry.name === String(event.tool));
        if (index < 0) continue;
        const [entry] = open.splice(index, 1) as [{ name: string; t: number; ask: boolean }];
        const gap = frame.t - entry.t;
        if (entry.ask) {
          if (personMs !== null) personMs += gap;
        } else if (toolMs !== null) toolMs += gap;
      } else if (event.type === 'structured_event') {
        const { type, payload } = inner(frame);
        if (type === 'model.turn' && typeof payload.ms === 'number') modelMs += payload.ms;
        if (type === 'tool.approval.required') approvalAt = frame.t;
      }
    }
    if (open.length) {
      toolMs = null;
      personMs = null;
    }
    wallMs += last;
  }
  if (toolMs === null || personMs === null) {
    return { wallMs, modelMs, toolMs, personMs, harnessMs: null };
  }
  return { wallMs, modelMs, toolMs, personMs, harnessMs: Math.max(0, wallMs - modelMs - toolMs - personMs) };
}
