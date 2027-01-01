import { asOutsideAgent, type OutsideAgentId } from '@/lib/agents/outside/types';
import { asEffortLevel, type EffortLevel } from '@/lib/agent/providers/effort';
import type { AgentEvent } from './runtime/events';
import type { MissionView } from './runtime/goalStore';

/**
 * What the run header, the run line and the run log show, worked out from the run's own events. Everything here comes from
 * event times and typed fields, so a page that reloads and replays the events draws the same picture.
 */

export type RunLane = 'plan' | 'edit' | 'test';

/** Questions about trusting a folder, its hooks or a tool server. The run goes on without them until they are answered. */
const BESIDE_THE_RUN = /^(trust|hooks|mcp):/;

/** One point on the run line. `end` closes a stretch of the same kind of work. */
export interface RunStretch {
  lane: RunLane;
  start: number;
  end: number;
}

export interface RunMark {
  kind: 'failed' | 'passed' | 'model' | 'goal';
  at: number;
  lane: RunLane;
  text: string;
}

/** A model request that failed or stalled, for the log. */
export interface RunModelProblem {
  at: number;
  provider: string;
  model: string;
  outcome: 'failed' | 'stalled';
  ms: number;
  status?: number;
  reason?: string;
}

export interface RunGoal {
  condition: string;
  status: 'active' | 'waiting' | 'asleep' | 'met' | 'stopped' | 'out_of_time' | 'stalled' | 'failed';
  note?: string;
  maxMs: number;
  usedMs: number;
  checkCount: number;
  /** Time spent waiting on the model provider, not counted in usedMs. */
  outageMs?: number;
  lastCheck?: { at: number; met: boolean; reason: string };
  runId?: string;
  /** The mission document's facts, when the goal has one (goalStore goalView). */
  mission?: MissionView;
}

export interface RunInfo {
  runId?: string;
  startedAt: number;
  endedAt?: number;
  /** The other agent that did the work. Absent when it was Codoptic's own. */
  agent?: OutsideAgentId;
  /** How hard the model thinks, as the run was started (effort.ts). Absent when the run kept the model's default. */
  effort?: EffortLevel;
  /** The label the picker showed for that level (Default, not Off, where nothing turns thinking off). */
  effortLabel?: string;
  /** The model that answered last, and how many times the answering model changed. */
  provider?: string;
  model?: string;
  modelChanges: number;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  /** Time spent in model replies. Helpers answer at the same time as each other, so this can pass the run's own length. */
  modelMs?: number;
  /** Time the run stood still for the person: from an approval request until nothing was waiting any more. */
  waitedMs?: number;
  /** Approval requests open now, and since when at least one has been. */
  waiting?: { ids: string[]; since: number };
  stretches: RunStretch[];
  marks: RunMark[];
  problems: RunModelProblem[];
  goal?: RunGoal;
  /** The last event counted, so a replayed one is not counted twice. */
  sequence?: number;
}

const MAX_STRETCHES = 400;
const MAX_MARKS = 200;
const MAX_PROBLEMS = 100;

/** Which lane a tool's work belongs to. Anything not listed is reading and planning. */
const TOOL_LANES: Record<string, RunLane> = {
  edit_file: 'edit', create_files: 'edit', create_directory: 'edit', restore_checkpoint: 'edit',
  run_command: 'test', run_validation_matrix: 'test', read_lints: 'test', compile_diagram: 'test',
  terminal_start: 'test', terminal_write: 'test', terminal_read: 'test', terminal_wait: 'test', job_output: 'test',
  browser_preview_check: 'test', browser_open: 'test', browser_click: 'test', browser_type: 'test', browser_screenshot: 'test', browser_eval: 'test', browser_console: 'test',
};

export function laneForTool(tool: string): RunLane {
  return Object.hasOwn(TOOL_LANES, tool) ? TOOL_LANES[tool]! : 'plan';
}

function extend(info: RunInfo, lane: RunLane, at: number): RunStretch[] {
  const last = info.stretches.at(-1);
  if (last?.lane === lane) return [...info.stretches.slice(0, -1), { ...last, end: Math.max(last.end, at) }];
  const closed = last ? [...info.stretches.slice(0, -1), { ...last, end: Math.max(last.end, at) }] : [];
  return [...closed, { lane, start: at, end: at }].slice(-MAX_STRETCHES);
}

const mark = (info: RunInfo, next: RunMark): RunMark[] => [...info.marks, next].slice(-MAX_MARKS);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export function emptyRunInfo(startedAt: number, runId?: string): RunInfo {
  return { runId, startedAt, modelChanges: 0, inputTokens: 0, outputTokens: 0, turns: 0, stretches: [], marks: [], problems: [] };
}

/** The run info after one event. Returns the same object when the event changes nothing. */
export function reduceRunInfo(current: RunInfo | undefined, event: AgentEvent): RunInfo | undefined {
  const at = event.createdAt;
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  if (event.type === 'run.created') {
    // The checks after a confirmed diff go on in the same run; a new run starts a new line.
    if (current && current.runId === event.runId) return { ...current, endedAt: undefined };
    return { ...emptyRunInfo(at, event.runId), agent: asOutsideAgent(payload.agent), effort: asEffortLevel(payload.effort), effortLabel: text(payload.effortLabel) || undefined, sequence: event.sequence, goal: current?.goal?.status === 'active' ? current.goal : undefined };
  }
  if (!current) return current;
  if (event.sequence !== undefined && current.sequence !== undefined && event.sequence <= current.sequence) return current;
  const next = reduceKnown(current, event.type, payload, at);
  return next === current ? current : { ...next, sequence: event.sequence ?? current.sequence };
}

function reduceKnown(info: RunInfo, type: string, payload: Record<string, unknown>, at: number): RunInfo {
  const lane = info.stretches.at(-1)?.lane ?? 'plan';
  switch (type) {
    case 'model.turn': {
      const model = text(payload.model) || info.model;
      const changed = Boolean(info.model && model && model !== info.model);
      return {
        ...info,
        model,
        provider: text(payload.provider) || info.provider,
        modelChanges: info.modelChanges + (changed ? 1 : 0),
        inputTokens: info.inputTokens + count(payload.promptTokens),
        outputTokens: info.outputTokens + count(payload.completionTokens),
        turns: info.turns + 1,
        modelMs: (info.modelMs ?? 0) + count(payload.ms),
        stretches: extend(info, lane, at),
        marks: changed ? mark(info, { kind: 'model', at, lane, text: `Model changed to ${shortModel(model!)}` }) : info.marks,
      };
    }
    case 'model.attempt': {
      const outcome = payload.outcome === 'stalled' ? 'stalled' : 'failed';
      const problem: RunModelProblem = {
        at, provider: text(payload.provider), model: text(payload.model), outcome, ms: count(payload.ms),
        ...(typeof payload.status === 'number' ? { status: payload.status } : {}),
        ...(text(payload.reason) ? { reason: text(payload.reason).slice(0, 300) } : {}),
      };
      return { ...info, problems: [...info.problems, problem].slice(-MAX_PROBLEMS) };
    }
    case 'tool.started':
      return { ...info, stretches: extend(info, laneForTool(text(payload.tool)), at) };
    case 'tool.approval.required': {
      const id = text(payload.toolCallId);
      // Asked beside the run, which carries on without an answer: nothing stands still for these.
      if (!id || BESIDE_THE_RUN.test(id) || info.waiting?.ids.includes(id)) return info;
      return { ...info, waiting: { ids: [...(info.waiting?.ids ?? []), id], since: info.waiting?.since ?? at } };
    }
    case 'tool.approved':
    case 'tool.rejected':
    case 'tool.approval.timeout': {
      const ids = info.waiting?.ids.filter((id) => id !== payload.toolCallId);
      if (!info.waiting || !ids || ids.length === info.waiting.ids.length) return info;
      if (ids.length) return { ...info, waiting: { ...info.waiting, ids } };
      return { ...info, waiting: undefined, waitedMs: (info.waitedMs ?? 0) + Math.max(0, at - info.waiting.since) };
    }
    case 'file.long_write':
      return { ...info, stretches: extend(info, 'edit', at) };
    case 'validation.started':
      return { ...info, stretches: extend(info, 'test', at) };
    case 'validation.completed':
    case 'validation.failed': {
      const stretches = extend(info, 'test', at);
      if (payload.status !== 'passed' && payload.status !== 'failed') return { ...info, stretches };
      const passed = payload.status === 'passed';
      return { ...info, stretches, marks: mark(info, { kind: passed ? 'passed' : 'failed', at, lane: 'test', text: `${text(payload.command) || 'Checks'} ${passed ? 'passed' : 'failed'}` }) };
    }
    case 'goal.updated': {
      const goal = payload as unknown as RunGoal;
      const checked = goal.lastCheck && goal.checkCount > (info.goal?.checkCount ?? 0);
      return {
        ...info,
        goal,
        marks: checked ? mark(info, { kind: goal.lastCheck!.met ? 'passed' : 'goal', at, lane, text: `Goal check: ${goal.lastCheck!.reason}` }) : info.marks,
      };
    }
    case 'run.completed':
    case 'run.failed':
    case 'run.cancelled':
    case 'run.paused':
      return { ...info, endedAt: at, stretches: info.stretches.length ? extend(info, lane, at) : info.stretches };
    default:
      return info;
  }
}

/** `nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b` is `nemotron-3.5-super-vl-120b-a12b`: the part that tells models apart. */
export function shortModel(model: string): string {
  return model.split('/').filter(Boolean).at(-1) ?? model;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${Math.floor(minutes / 60)} h`;
}

export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

export const GOAL_STATUS_TEXT: Record<RunGoal['status'], string> = {
  active: 'Working towards the goal',
  waiting: 'Waiting for you',
  asleep: 'Asleep, wakes by itself',
  met: 'Goal met',
  stopped: 'Stopped by you',
  out_of_time: 'Time ran out before the goal was met',
  stalled: 'Stopped: no progress between checks',
  failed: 'Stopped by an error',
};
