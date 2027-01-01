import { existsSync } from 'node:fs';
import { splitAttached, withAttached } from '@/lib/remote/attachmentLimits';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { asOutsideAgent, type OutsideAgentId } from '@/lib/agents/outside/types';
import type { RunInfo } from '../runInfo';
import { reduceRunInfo } from '../runInfo';
import { redactSecretText } from '@/lib/security/secrets';
import { writeFileAtomic } from './atomicWrite';
import type { AgentEvent } from './events';
import { ownerIsAlive } from './recordStore';
import { sendRunSignal } from './runSignals';
import { createRunSpendMeter } from './spendMeter';

/**
 * One small record per run, for the run board: what it was asked, how it is going, and whether it needs the person. It is
 * worked out from the run's own events, so nothing has to report its state twice. The records are on disk because a run
 * outlives the page that started it, and a server that stopped part-way must not leave a run shown as working.
 */

/**
 * working: getting on with it. waiting: a person has to answer or approve. queued: waiting for a free run slot.
 * asleep: it ended its turn to wait, and wakes by itself. blocked: the model provider cannot answer and the run is waiting to try again. The rest say how it ended.
 */
export type RunState = 'working' | 'waiting' | 'queued' | 'blocked' | 'done' | 'failed' | 'stopped' | 'interrupted' | 'asleep';

const ENDED: ReadonlySet<RunState> = new Set(['asleep', 'done', 'failed', 'stopped', 'interrupted']);
/** The run wrote its own ending (or a person stopped it), as opposed to a server that went away under it. */
/** The folder to look in for a run's project: its copy while that is there, else the project. */
export const folderOfRun = (run: Pick<RunIndexRecord, 'projectRoot' | 'homeRoot'>): string => (run.homeRoot && !existsSync(run.projectRoot) ? run.homeRoot : run.projectRoot);

export const endedByItself = (run: { state: RunState; note?: string }): boolean => hasEnded(run.state) && run.state !== 'interrupted';
export const hasEnded = (state: RunState): boolean => ENDED.has(state);

const RecordSchema = z.object({
  version: z.literal(1),
  runId: z.string(),
  sessionId: z.string(),
  projectRoot: z.string(),
  projectName: z.string(),
  title: z.string(),
  /** What it was asked, for search_sessions. Secrets are removed and it is cut; absent in a record written before this existed. */
  request: z.string().optional(),
  /** The answers this run began with, when it went on from the agent's questions. A page shows these and not the request again. */
  said: z.string().optional(),
  mode: z.string(),
  state: z.enum(['working', 'waiting', 'queued', 'blocked', 'done', 'failed', 'stopped', 'interrupted', 'asleep']),
  /** What it is waiting for, why it is blocked, or how it ended, in words for the person. */
  note: z.string().optional(),
  /** The start of its last answer, so an alert can say what came of it. */
  answer: z.string().optional(),
  startedAt: z.number(),
  updatedAt: z.number(),
  endedAt: z.number().optional(),
  model: z.string().optional(),
  /** Another agent on this Mac did the work. */
  agent: z.custom<OutsideAgentId>((id) => Boolean(asOutsideAgent(id))).optional().catch(undefined),
  tokens: z.number(),
  /** Estimated cost in US dollars, from the provider's rates. Absent on a record written before this existed. */
  usd: z.number().optional(),
  turns: z.number(),
  filesChanged: z.number().optional(),
  /** It ended, but its own checks did not all pass: shown as needing a look, never as a clean finish. */
  needsLook: z.boolean().optional(),
  /** The conversation that started it with start_run. */
  startedBy: z.string().optional(),
  /** The run worked in its conversation's own copy of the project (a branch of its own). */
  ownCopy: z.boolean().optional(),
  /** The project that copy was made from. `projectRoot` is the copy, which goes once its work is saved on the branch. */
  homeRoot: z.string().optional(),
  /** Set on a run that is one of several tries at the same task (compareRuns.ts). */
  comparisonId: z.string().optional(),
  /** Set on a run that is one round of an improve-by-number goal: the goal's session. Such runs are not listed as conversations. */
  improveGoal: z.string().optional(),
  /** The process that owns it: a record left "working" by a process that is gone was interrupted. */
  pid: z.number(),
});

export type RunIndexRecord = z.infer<typeof RecordSchema>;

export const INTERRUPTED_RUN_MESSAGE = 'Interrupted: the server stopped before this run finished. Its conversation is saved; send a message to continue from it.';

const FLUSH_MS = 10_000;
const TITLE_CHARS = 160;
const REQUEST_CHARS = 4_000;
const ANSWER_CHARS = 1_200;
/** A wait for the provider shorter than this is an ordinary retry, not worth showing as blocked. */
const BLOCKED_FROM_MS = 30_000;

function indexDir(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_runs');
}

const recordPath = (runId: string): string => path.join(indexDir(), `${createHash('sha256').update(runId).digest('hex').slice(0, 32)}.json`);

const QUESTION_NOTE = 'It has a question for you.';

/** Runs that stopped short, or asked something, whose conversation has gone on in a later run: nothing is left for the person to do about them. */
export function wentOn(runs: readonly RunIndexRecord[]): Set<string> {
  const latest = new Map<string, number>();
  for (const run of runs) latest.set(run.sessionId, Math.max(latest.get(run.sessionId) ?? 0, run.startedAt));
  return new Set(runs.filter((run) => (run.state === 'interrupted' || run.state === 'asleep' || (run.state === 'waiting' && run.note === QUESTION_NOTE)) && latest.get(run.sessionId)! > run.startedAt).map((run) => run.runId));
}

const words = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 400) : undefined);

/** The record's state after one event, from the event's type and typed fields. */
function stateAfter(record: RunIndexRecord, type: AgentEvent['type'], payload: Record<string, unknown>): Pick<RunIndexRecord, 'state' | 'note' | 'needsLook'> {
  switch (type) {
    case 'run.created':
      // Also a run that waited for a decision on its changes and goes on.
      return { state: 'working', note: undefined, needsLook: undefined };
    case 'tool.approval.required':
      // An edit proposed in Confirm mode holds nothing up: the run goes on, and says so itself when its changes are ready.
      if (typeof payload.toolCallId !== 'string') return { state: record.state, note: record.note };
      return { state: 'waiting', note: `Approve or refuse: ${words(payload.tool) ?? words(payload.name) ?? 'an action'}` };
    case 'run.waiting_for_slot':
      return { state: 'queued', note: 'Waiting for another run to finish.' };
    case 'turn.retried':
      return typeof payload.waitMs === 'number' && payload.waitMs >= BLOCKED_FROM_MS
        ? { state: 'blocked', note: words(payload.reason) ?? 'The model provider cannot answer yet.' }
        : { state: record.state, note: record.note };
    case 'model.turn':
    case 'tool.started':
    case 'tool.completed':
    case 'tool.approved':
    case 'tool.rejected':
      return { state: 'working', note: undefined };
    case 'plan.updated':
      return payload.phase === 'awaiting_clarification' ? { state: 'waiting', note: QUESTION_NOTE } : { state: record.state, note: record.note };
    case 'run.completed': {
      if (payload.phase === 'awaiting_clarification') return { state: 'waiting', note: QUESTION_NOTE };
      if (payload.status === 'asleep') return { state: 'asleep', note: words(payload.summary) };
      if (payload.status === 'cancelled') return { state: 'stopped', note: undefined };
      if (payload.status === 'awaiting_review') return { state: 'waiting', note: 'Its changes are ready for you to review.' };
      return { state: 'done', note: payload.status === 'verified' ? undefined : words(payload.summary), needsLook: payload.status === 'needs_review' || undefined };
    }
    case 'run.failed':
      return { state: 'failed', note: words(payload.message) };
    case 'run.cancelled':
      return { state: 'stopped', note: undefined };
    default:
      return { state: record.state, note: record.note };
  }
}

/** What a request is called in a list: its first line. A heading such as "Fix these:" says nothing alone, so the line under it goes with it. */
/** Skills and commands named at the start (`/pack:skill`) say how, not what. The words after them are the title; alone, the last one's short name is. */
function withoutCommands(line: string): string {
  const words = line.replace(/^(?:\/[a-z0-9][\w-]*(?::[\w-]+)*(?=\s|$)\s*)+/i, '').trim();
  return words || line.replace(/^.*[/:]/, '').trim() || line;
}

export function titleOf(request: string): string {
  const [first = 'Untitled run', second] = splitAttached(request).text.split('\n').map((line) => line.trim()).filter(Boolean).map((line, index) => (index === 0 && line.startsWith('/') ? withoutCommands(line) : line));
  const under = first.endsWith(':') && first.length < 40 ? second?.replace(/^(?:[-*•]|\d+[.)/])\s*/, '') : undefined;
  return (under ? `${first} ${under}` : first).slice(0, TITLE_CHARS);
}

/** Keeps one run's record up to date as its events happen. Never throws: a board that cannot be written stops no run. */
export class RunRecorder {
  private info: RunInfo | undefined;
  private writtenAt = 0;
  private writing: Promise<void> = Promise.resolve();
  readonly record: RunIndexRecord;

  constructor(start: Pick<RunIndexRecord, 'runId' | 'sessionId' | 'projectRoot' | 'projectName' | 'mode'> & { request: string; said?: string; comparisonId?: string; improveGoal?: string; startedBy?: string; ownCopy?: boolean; homeRoot?: string; agent?: OutsideAgentId }) {
    const { request: asked, said, ownCopy, ...known } = start;
    const request = redactSecretText(asked);
    const { text: asText, lines } = splitAttached(request);
    const now = Date.now();
    this.record = {
      version: 1, ...known, ...(ownCopy ? { ownCopy } : {}),
      title: titleOf(request),
      // The list of attached files stays whole: a page shows them from it.
      request: withAttached(asText.slice(0, REQUEST_CHARS), lines),
      ...(said ? { said: redactSecretText(said).slice(0, REQUEST_CHARS) } : {}),
      state: 'working', startedAt: now, updatedAt: now, tokens: 0, turns: 0, pid: process.pid,
    };
  }

  /** For a run that waited for the person to decide on its changes and now goes on under the same id. */
  static reopen(record: RunIndexRecord): RunRecorder {
    const recorder = new RunRecorder({ ...record, request: record.request ?? record.title });
    Object.assign(recorder.record, record, { endedAt: undefined, pid: process.pid });
    return recorder;
  }

  event(event: AgentEvent): void {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const before = this.record.state;
    this.info = reduceRunInfo(this.info, event);
    Object.assign(this.record, stateAfter(this.record, event.type, payload), { updatedAt: event.createdAt });
    if (this.info) {
      // The same rates the run's spend limit uses, so the figure a phone shows matches what the run was held to.
      const meter = createRunSpendMeter(this.info.provider ?? '');
      meter.record({ promptTokens: this.info.inputTokens, completionTokens: this.info.outputTokens });
      Object.assign(this.record, { model: this.info.model, tokens: this.info.inputTokens + this.info.outputTokens, usd: meter.usd(), turns: this.info.turns });
    }
    if (event.type === 'message.assistant.completed' && typeof payload.content === 'string') {
      const answer = redactSecretText(payload.content.trim());
      this.record.answer = answer.length > ANSWER_CHARS ? `${answer.slice(0, ANSWER_CHARS).trimEnd()}…` : answer;
    }
    if (Array.isArray(payload.filesChanged)) this.record.filesChanged = payload.filesChanged.length;
    if (hasEnded(this.record.state)) this.record.endedAt = event.createdAt;
    const toolCallId = event.type === 'tool.approval.required' && typeof payload.toolCallId === 'string' ? payload.toolCallId : undefined;
    if (toolCallId || before !== this.record.state || event.type === 'run.created') sendRunSignal({ run: { ...this.record }, before, toolCallId });
    if (event.type === 'run.created' || before !== this.record.state || Date.now() - this.writtenAt > FLUSH_MS) this.flush();
  }

  /** The run is over. One that ended without saying so (Stop between events, a crash inside it) is closed here. */
  async close(stopped: boolean): Promise<void> {
    const before = this.record.state;
    if (this.record.state === 'working' || this.record.state === 'queued' || this.record.state === 'blocked') {
      this.record.state = stopped ? 'stopped' : 'failed';
      this.record.note = stopped ? undefined : 'The run ended without a result.';
    }
    this.record.endedAt ??= Date.now();
    if (before !== this.record.state) sendRunSignal({ run: { ...this.record }, before });
    this.flush();
    await this.writing;
  }

  private flush(): void {
    this.writtenAt = Date.now();
    const text = JSON.stringify(this.record);
    this.writing = this.writing
      .then(async () => {
        await fs.mkdir(indexDir(), { recursive: true, mode: 0o700 });
        await writeFileAtomic(recordPath(this.record.runId), text);
      })
      .catch(() => undefined);
  }
}

/** Parsed records by file, so a refresh re-reads only the files that changed since the last look. */
const parsedByFile = new Map<string, { key: string; record: RunIndexRecord | null }>();

/**
 * Every run record on this Mac, newest first. Records are never deleted by age: they are the conversations' history. A file is
 * parsed again only when its inode, size or time changed, so a list of thousands costs one directory read and a stat each.
 */
export async function allRunRecords(): Promise<RunIndexRecord[]> {
  const dir = indexDir();
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const seen = new Set<string>();
  const read = await Promise.all(
    names.filter((name) => name.endsWith('.json')).map(async (name) => {
      const file = path.join(dir, name);
      seen.add(file);
      try {
        const info = await fs.stat(file);
        const key = `${info.ino}:${info.size}:${info.mtimeMs}`;
        const known = parsedByFile.get(file);
        if (known?.key === key) return known.record;
        const parsed = RecordSchema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')));
        const record = parsed.success ? parsed.data : null;
        parsedByFile.set(file, { key, record });
        return record;
      } catch {
        return null;
      }
    }),
  );
  for (const file of parsedByFile.keys()) if (!seen.has(file)) parsedByFile.delete(file);
  return read.filter((record): record is RunIndexRecord => record !== null).sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * One round of an improve-by-number goal. Its run belongs to the goal: it is not a conversation of its own. Records written before the
 * goal was marked are recognised by their session name and their first line, so they are left out of the list too.
 */
export function isImproveRound(record: Pick<RunIndexRecord, 'sessionId' | 'title' | 'improveGoal'>): boolean {
  return record.improveGoal !== undefined || (/-try-\d+$/.test(record.sessionId) && record.title.startsWith('[improve round'));
}

/** Runs, newest first. A run whose process is gone is shown as interrupted. `isLive` answers for this process's own runs. Improve rounds are not listed. */
export async function listRunRecords(isLive: (runId: string) => boolean, limit = 100): Promise<RunIndexRecord[]> {
  return (await allRunRecords()).filter((record) => !isImproveRound(record)).slice(0, limit).map((record) => settleRecord(record, isLive));
}

/**
 * The runs of improve rounds, newest first. listRunRecords leaves them out (a round is not a conversation of its own), so the Runs
 * page lists them here, under their goal (V2 point 5).
 */
export async function listImproveRoundRecords(isLive: (runId: string) => boolean, limit = 200): Promise<RunIndexRecord[]> {
  return (await allRunRecords()).filter(isImproveRound).slice(0, limit).map((record) => settleRecord(record, isLive));
}

/** The round number a round run's first line names ("[improve round 3]"), or null. */
export function roundNumberOf(title: string): number | null {
  const match = /^\[improve round (\d+)\]/.exec(title);
  return match ? Number(match[1]) : null;
}

/** Every run of one conversation, newest first, with no limit: the newest 100 of all runs can leave out an old conversation. */
export async function listSessionRunRecords(sessionId: string, isLive: (runId: string) => boolean): Promise<RunIndexRecord[]> {
  return (await allRunRecords()).filter((record) => record.sessionId === sessionId).map((record) => settleRecord(record, isLive));
}

/** A finished run copied onto another conversation, so a fork can be listed and opened. */
export async function copyRunRecord(record: RunIndexRecord, runId: string, sessionId: string): Promise<void> {
  const next = { ...record, runId, sessionId };
  await fs.mkdir(indexDir(), { recursive: true, mode: 0o700 });
  await writeFileAtomic(recordPath(runId), JSON.stringify(next));
  parsedByFile.delete(recordPath(runId));
}

/** One run's record, or null when there is none. Settled the same way as the list, so both agree on a run's state. */
export async function readRunRecord(runId: string, isLive: (id: string) => boolean): Promise<RunIndexRecord | null> {
  try {
    const parsed = RecordSchema.safeParse(JSON.parse(await fs.readFile(recordPath(runId), 'utf8')));
    return parsed.success && parsed.data.runId === runId ? settleRecord(parsed.data, isLive) : null;
  } catch {
    return null;
  }
}

/** A run whose process is gone is shown as interrupted; one that ended, or asked the person something, is left as it is. */
function settleRecord(record: RunIndexRecord, isLive: (runId: string) => boolean): RunIndexRecord {
  // endedAt is set once the run let go: one that ended by asking the person something stays "waiting".
  if (hasEnded(record.state) || record.endedAt !== undefined) return record;
  // A restart of the Mac hands process numbers out again, so one from before it says nothing.
  const beforeBoot = record.updatedAt < Date.now() - os.uptime() * 1000;
  const alive = record.pid === process.pid ? isLive(record.runId) : !beforeBoot && ownerIsAlive(record.pid);
  return alive ? record : { ...record, state: 'interrupted' as const, note: 'The server stopped before this run finished. Its conversation is saved.', endedAt: record.updatedAt };
}
