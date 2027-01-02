import { DEFAULT_GOAL_HOURS } from '@/lib/code-space/goalLimit';
import { createHash } from 'node:crypto';
import { sleptBetween } from './macSleep';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from './atomicWrite';
import { withFileLock } from './fileLock';
import type { GoalMission } from './mission/document';
import { AgentRuntimeRequestSchema, type AgentRuntimeRequest } from './run/schemas';

/**
 * A goal: a finish condition the person sets, which a separate model checks each time the agent stops. The record is on
 * disk, so a goal outlives the process: a server that stopped part-way starts the run again (goalResume.ts). One goal per
 * session; a new one replaces it.
 */

/**
 * active: a run is working on it. waiting: the run stopped for the person (a question, an approval, a missing key).
 * asleep: it waits for a time or an event, and wakes by itself (wakes/dispatcher.ts).
 * met: the check passed. stopped: the person pressed Stop. out_of_time, stalled and failed say why it ended without being met.
 */
/**
 * done: an ordinary run ended on its own (a run has no goal to meet). Only a run's record uses it.
 */
export type GoalStatus = 'active' | 'waiting' | 'asleep' | 'met' | 'stopped' | 'out_of_time' | 'stalled' | 'failed' | 'done';

export interface GoalCheck {
  at: number;
  met: boolean;
  /** What the check found: what shows the condition holds, or what is still missing. */
  reason: string;
}

export interface GoalRecord {
  version: 1;
  /**
   * goal: a finish condition the separate judge checks. run: an ordinary Code-mode run, kept only so a server that stops part-way
   * can start it again from its saved conversation. A run has no condition and no judge.
   */
  kind: 'goal' | 'run';
  sessionId: string;
  projectRoot: string;
  condition: string;
  status: GoalStatus;
  /** Why it is in this status, in words for the person. */
  note?: string;
  createdAt: number;
  updatedAt: number;
  /** Working time allowed, and used by the runs before this one. */
  maxMs: number;
  usedMs: number;
  /** When the current run began, and when it was last known to be working. */
  runStartedAt?: number;
  /** The rest or outage wait the run is in, from when it began to when it ends. Kept so a restart finishes the rest it interrupted. */
  wait?: { from: number; until: number };
  /** A provider outage wait in progress: its clock is stopped, and the time is not working time (W1). */
  outage?: { from: number };
  /** Outage waiting so far, kept out of the working time up to a cap (OUTAGE_NOT_COUNTED_MAX_MS in goalDriver.ts). */
  outageMs?: number;
  /** Working time of the earlier allowances of this same goal, kept as history: a goal set again gets a new `maxMs` and starts `usedMs` at 0. */
  historyMs?: number;
  /** Outage waiting of the earlier allowances, kept as history (the cap applies to the current allowance's `outageMs` only). */
  historyOutageMs?: number;
  runId?: string;
  checks: GoalCheck[];
  checkCount: number;
  /** The checklist the judge derived from the condition on the first check (R1, R2...). Kept, so later checks judge the same items. */
  checklist?: string[];
  /** What the result is checked for, agreed before the work began. Kept, so a restarted run is held to the same list. */
  points?: Array<{ id: string; requirement: string; example: string; expected: string; asked?: string; passage?: string }>;
  /** How long it has got no further, kept so that a wait or a restart does not start the count again. */
  stall?: { mark: string; idle: number; rests: number; giveUps: number; /** The failing reason of the last check, when it was the same as before (goalFinish.ts). */ sig?: string };
  /** Doubtful finishes sent back so far. One return is allowed; a second doubtful finish ends the goal as needing a look (Q3.5). */
  doubts?: number;
  /** How often each complaint of the independent check went back to the agent, by point, while it kept coming back. */
  complaints?: Record<string, number>;
  /** Points the independent check left open that the agent was asked to show: `after` is the evidence number at the asking. */
  unsettled?: { points: string[]; after: number; asked: number };
  /** The mission document's facts beside the checklist: its checks, what was found on the way, its rounds (mission/document.ts). */
  mission?: GoalMission;
  /** Restarts after a server stop since the run last completed a turn. */
  restartsWithoutProgress: number;
  /** The request that started it, without its key: what a restart runs again. */
  request: Omit<AgentRuntimeRequest, 'apiKey'>;
  /** A key came with the request. It is not kept: a restart uses the server's stored key for the provider, or asks once. */
  keyTyped?: boolean;
  /** The person has been asked once for the key after a restart, so the same question is not sent again. */
  keyAsked?: boolean;
  /** Set on an improve-by-number goal (V2 piece 1). Absent on every other goal, so older records load as before. */
  goalKind?: 'improve';
  /** The measure and its rules, for an improve goal. The loop's rounds live in its own state file (lib/improve/state.ts). */
  improve?: ImproveSettings;
  /** Notes the person wrote to the improve goal; the agent hears them with its next round. */
  improveNotes?: string[];
  /** When an improve goal paused for an outage will try again (ms since the epoch). Set only while it waits. */
  improveRetryAt?: number;
}

/** The measure the person set up for an improve goal (piece 1 of V2). Validated again where it is read. */
export interface ImproveSettings {
  /** The command run in a try's folder, e.g. `npm run bench`. */
  command: string;
  rule: { kind: 'line'; pattern: string } | { kind: 'json'; path: string[] };
  direction: 'lower' | 'higher';
  /** Optional target in the measure's unit. Reaching it is confirmed by more runs. */
  target?: number;
  /** The project's own checks, run in a try's folder before anything is measured. */
  checksCommand?: string;
  /** The measure's frozen files. Unset: proposed from the command (proposeMeasureSpecs). */
  frozen?: Array<{ kind: 'file'; rel: string } | { kind: 'script'; rel: 'package.json'; key: string }>;
  runsPerMeasure?: number;
  maxRuns?: number;
  noGainRounds?: number;
  maxRounds?: number;
  measureTimeoutMs?: number;
  /** Working time allowed, in hours. */
  maxHours?: number;
}

const HOUR = 60 * 60_000;
/** The person decided a goal ends when it is met, not when a clock runs out (26 Dec 2026): 90 days of working time unless they set less. */
export { DEFAULT_GOAL_HOURS };
export const MAX_GOAL_HOURS = DEFAULT_GOAL_HOURS;
const CHECKS_KEPT = 50;
const CONDITION_CHARS = 40_000;

/** The measure settings of an improve goal, as stored and as a request sends them. */
export const ImproveSettingsSchema = z.object({
    command: z.string().min(1).max(2_000),
    rule: z.union([z.object({ kind: z.literal('line'), pattern: z.string().min(1).max(500) }), z.object({ kind: z.literal('json'), path: z.array(z.string()).max(20) })]),
    direction: z.enum(['lower', 'higher']),
    target: z.number().finite().optional(),
    checksCommand: z.string().max(2_000).optional(),
    frozen: z.array(z.union([z.object({ kind: z.literal('file'), rel: z.string() }), z.object({ kind: z.literal('script'), rel: z.literal('package.json'), key: z.string() })])).optional(),
    runsPerMeasure: z.number().int().min(1).max(10).optional(),
    maxRuns: z.number().int().min(1).max(10).optional(),
    noGainRounds: z.number().int().min(1).max(100).optional(),
    maxRounds: z.number().int().min(1).max(1_000).optional(),
    measureTimeoutMs: z.number().int().min(1_000).max(3_600_000).optional(),
    maxHours: z.number().min(0.05).max(2160).optional(),
});

const RecordSchema = z.object({
  version: z.literal(1),
  /** Records written before runs were kept are goals. */
  kind: z.enum(['goal', 'run']).default('goal'),
  sessionId: z.string(),
  projectRoot: z.string(),
  condition: z.string(),
  status: z.enum(['active', 'waiting', 'asleep', 'met', 'stopped', 'out_of_time', 'stalled', 'failed', 'done']),
  note: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  maxMs: z.number(),
  usedMs: z.number(),
  runStartedAt: z.number().optional(),
  wait: z.object({ from: z.number(), until: z.number() }).optional(),
  outage: z.object({ from: z.number() }).optional(),
  outageMs: z.number().optional(),
  historyMs: z.number().optional(),
  historyOutageMs: z.number().optional(),
  runId: z.string().optional(),
  checks: z.array(z.object({ at: z.number(), met: z.boolean(), reason: z.string() })),
  checkCount: z.number(),
  checklist: z.array(z.string()).optional(),
  points: z.array(z.object({ id: z.string(), requirement: z.string(), example: z.string(), expected: z.string(), asked: z.string().optional(), passage: z.string().optional() })).optional(),
  stall: z.object({ mark: z.string(), idle: z.number(), rests: z.number(), giveUps: z.number(), sig: z.string().optional() }).optional(),
  doubts: z.number().optional(),
  complaints: z.record(z.string(), z.number()).optional(),
  unsettled: z.object({ points: z.array(z.string()), after: z.number(), asked: z.number() }).optional(),
  mission: z.object({
    file: z.string().optional(), written: z.string().optional(), askedTests: z.object({ asks: z.boolean(), quote: z.string().nullable() }).optional(), unmet: z.array(z.number()).optional(), looked: z.boolean().optional(), roundCount: z.number(), outOfScope: z.array(z.string()),
    checks: z.array(z.object({ command: z.string(), by: z.enum(['project', 'agent', 'person']), script: z.string().optional(), last: z.object({ at: z.number(), result: z.enum(['passed', 'failed', 'failed before too', 'not run']) }).optional(), inCopy: z.object({ at: z.number(), result: z.enum(['passed', 'failed', 'not run']), unchecked: z.boolean().optional() }).optional() })),
    items: z.array(z.object({ text: z.string(), state: z.enum(['open', 'done', 'dropped']), why: z.string().optional() })),
    rounds: z.array(z.object({ n: z.number(), at: z.number(), ms: z.number(), shown: z.number(), of: z.number(), failed: z.array(z.string()), files: z.number(), note: z.string() })),
    frozen: z.record(z.string(), z.object({ hash: z.string(), body: z.string() })).optional(),
  }).optional(),
  restartsWithoutProgress: z.number(),
  request: AgentRuntimeRequestSchema.omit({ apiKey: true }),
  keyTyped: z.boolean().optional(),
  keyAsked: z.boolean().optional(),
  goalKind: z.literal('improve').optional(),
  improve: ImproveSettingsSchema.optional(),
  improveNotes: z.array(z.string().max(2_000)).max(50).optional(),
  improveRetryAt: z.number().optional(),
});

export function goalDir(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_goals');
}

function fileNamed(key: string): string {
  return path.join(goalDir(), `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`);
}

/** A session's goal. One per session. */
function goalFile(sessionId: string): string {
  return fileNamed(sessionId);
}

/** A session's ordinary run, kept apart from its goal so a plain run never replaces the record the page reads for a goal. */
function runFile(sessionId: string): string {
  return fileNamed(`run:${sessionId}`);
}

function fileFor(record: Pick<GoalRecord, 'kind' | 'sessionId'>): string {
  return record.kind === 'run' ? runFile(record.sessionId) : goalFile(record.sessionId);
}

/** The goal a request sets: its goal field, or a message that starts with `/goal`. */
export function goalFromRequest(request: Pick<AgentRuntimeRequest, 'goal' | 'messages' | 'mode'>): { condition: string; maxMs: number } | null {
  if (request.mode && request.mode !== 'code') return null;
  const latest = [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
  const condition = (request.goal?.condition ?? goalCommand(latest) ?? '').trim().slice(0, CONDITION_CHARS);
  if (!condition) return null;
  const hours = Math.min(MAX_GOAL_HOURS, request.goal?.maxHours ?? DEFAULT_GOAL_HOURS);
  return { condition, maxMs: Math.round(hours * HOUR) };
}

/**
 * The finish condition after `/goal`, or null when the message is not that command. Other commands may stand before it
 * (`/qa-tester /goal every test passes`) or right after it (`/goal /qa-tester every test passes`).
 */
export function goalCommand(text: string): string | null {
  const match = GOAL.exec(text.trim());
  return match ? (match[2] ?? '').replace(LEADING_COMMANDS, '').trim() : null;
}

/** The same message without `/goal`: the commands and the condition, for the agent to work from. */
export function withoutGoal(text: string): string {
  const match = GOAL.exec(text.trim());
  return match ? `${match[1] ?? ''}${(match[2] ?? '').trim()}` : text;
}

const COMMAND = '\\/[a-z][a-z0-9-]{0,63}\\s+';
const GOAL = new RegExp(`^((?:${COMMAND})*?)\\/goal(?:\\s+([\\s\\S]*))?$`);
const LEADING_COMMANDS = new RegExp(`^(?:${COMMAND})+`);

async function readRecord(file: string, sessionId: string): Promise<GoalRecord | null> {
  try {
    const parsed = RecordSchema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')));
    return parsed.success && parsed.data.sessionId === sessionId ? (parsed.data as GoalRecord) : null;
  } catch {
    return null;
  }
}

export async function loadGoal(sessionId: string): Promise<GoalRecord | null> {
  return readRecord(goalFile(sessionId), sessionId);
}

/** The session's ordinary run record, if it has one. */
export async function loadRun(sessionId: string): Promise<GoalRecord | null> {
  return readRecord(runFile(sessionId), sessionId);
}

export async function listGoals(): Promise<GoalRecord[]> {
  const names = await fs.readdir(goalDir()).catch(() => [] as string[]);
  const found = await Promise.all(
    names.filter((name) => name.endsWith('.json')).map(async (name) => {
      try {
        const parsed = RecordSchema.safeParse(JSON.parse(await fs.readFile(path.join(goalDir(), name), 'utf8')));
        return parsed.success ? (parsed.data as GoalRecord) : null;
      } catch {
        return null;
      }
    }),
  );
  return found.filter((goal): goal is GoalRecord => goal !== null);
}

async function write(goal: GoalRecord): Promise<GoalRecord> {
  const next = { ...goal, checks: goal.checks.slice(-CHECKS_KEPT), updatedAt: Date.now() };
  await fs.mkdir(goalDir(), { recursive: true });
  await writeFileAtomic(fileFor(goal), `${JSON.stringify(next, null, 2)}\n`);
  await fs.chmod(fileFor(goal), 0o600).catch(() => undefined);
  return next;
}

/**
 * Sets a goal. The same condition again, for a goal not yet met, keeps what was done: its time, its checks, its checklist and its
 * mission document (W1). A different condition starts fresh, with no time and no history.
 */
export async function createGoal(input: { condition: string; maxMs: number; root: string; request: AgentRuntimeRequest }): Promise<GoalRecord> {
  // As for runs: the key and the pictures are not kept on disk; a resumed goal reads its text.
  const { apiKey: _key, images: _images, ...request } = input.request;
  const now = Date.now();
  const before = await loadGoal(request.sessionId).catch(() => null);
  const kept = before && before.kind === 'goal' && before.condition === input.condition && before.projectRoot === input.root && before.status !== 'met' ? before : null;
  // A goal set again gets the full new allowance. The time of the earlier allowances is kept as history, shown apart.
  const history = kept ? (kept.historyMs ?? 0) + kept.usedMs : 0;
  return write({
    version: 1, kind: 'goal', sessionId: request.sessionId, projectRoot: input.root, condition: input.condition, status: 'active', createdAt: kept?.createdAt ?? now, updatedAt: now,
    maxMs: input.maxMs, usedMs: 0, checks: kept?.checks ?? [], checkCount: kept?.checkCount ?? 0,
    ...(kept ? { checklist: kept.checklist, points: kept.points, mission: kept.mission } : {}),
    ...(history ? { historyMs: history } : {}),
    // The outage cap (6 h) is per allowance: the earlier outage time is kept as history, and the new allowance starts at 0.
    ...(kept && (kept.outageMs ?? 0) + (kept.historyOutageMs ?? 0) > 0 ? { historyOutageMs: (kept.historyOutageMs ?? 0) + (kept.outageMs ?? 0) } : {}),
    restartsWithoutProgress: 0, request, keyTyped: Boolean(input.request.apiKey),
  });
}

/**
 * An ordinary Code-mode run, active from now. It is kept only so a server that stops part-way can start it again from its
 * saved conversation: no condition, no judge. It replaces the session's previous run record, never its goal.
 */
export async function createRun(input: { runId: string; root: string; request: AgentRuntimeRequest }): Promise<GoalRecord> {
  // Pictures are not kept: a resumed run reads its text, and picture data would otherwise sit on disk in this record.
  const { apiKey: _key, images: _images, ...request } = input.request;
  const now = Date.now();
  return write({
    version: 1, kind: 'run', sessionId: request.sessionId, projectRoot: input.root, condition: '', status: 'active', createdAt: now, updatedAt: now,
    maxMs: DEFAULT_GOAL_HOURS * HOUR, usedMs: 0, runId: input.runId, runStartedAt: now, checks: [], checkCount: 0, restartsWithoutProgress: 0, request, keyTyped: Boolean(input.request.apiKey),
  });
}

/**
 * Sets an improve-by-number goal (V2 piece 1). One per session, like a goal: a new one replaces the old record. The loop keeps its
 * own rounds and best version in its state file; this record is what the page reads and what a restart finds.
 */
export async function createImproveGoal(input: { settings: ImproveSettings; root: string; sessionId: string; request: AgentRuntimeRequest; maxMs: number }): Promise<GoalRecord> {
  const { apiKey: _key, images: _images, ...request } = input.request;
  const now = Date.now();
  return write({
    version: 1, kind: 'goal', goalKind: 'improve', improve: input.settings, sessionId: input.sessionId, projectRoot: input.root,
    condition: `Improve by number: ${input.settings.command}`, status: 'active', createdAt: now, updatedAt: now,
    maxMs: input.maxMs, usedMs: 0, checks: [], checkCount: 0, restartsWithoutProgress: 0, request, keyTyped: Boolean(input.request.apiKey),
  });
}

async function changeRecord(file: string, sessionId: string, change: (goal: GoalRecord) => void): Promise<GoalRecord | null> {
  await fs.mkdir(goalDir(), { recursive: true });
  return withFileLock(file, async () => {
    const goal = await readRecord(file, sessionId);
    if (!goal) return null;
    change(goal);
    return write(goal);
  });
}

/** Applies one change to the session's goal. Null when there is none. */
export async function updateGoal(sessionId: string, change: (goal: GoalRecord) => void): Promise<GoalRecord | null> {
  return changeRecord(goalFile(sessionId), sessionId, change);
}

/** Applies one change to the session's ordinary run record. Null when there is none. */
export async function updateRun(sessionId: string, change: (goal: GoalRecord) => void): Promise<GoalRecord | null> {
  return changeRecord(runFile(sessionId), sessionId, change);
}

/** Applies a change to whichever record this run keeps: its goal, or its ordinary run record. */
export function updateOwnRecord(record: Pick<GoalRecord, 'kind' | 'sessionId'>, change: (goal: GoalRecord) => void): Promise<GoalRecord | null> {
  return record.kind === 'run' ? updateRun(record.sessionId, change) : updateGoal(record.sessionId, change);
}

/** How long the current run has worked, without the time this computer slept. */
const workedSince = (startedAt: number, until: number) => Math.max(0, until - startedAt - sleptBetween(startedAt, until));

/** Working time left, counting the current run up to `now`. */
export function goalTimeLeft(goal: GoalRecord, now = Date.now()): number {
  return goal.maxMs - goal.usedMs - (goal.runStartedAt ? workedSince(goal.runStartedAt, now) : 0);
}

/** Moves the current run's time into the total. `until` is when it was last working (a restart does not count the time it was down). */
export function closeRunTime(goal: GoalRecord, until = Date.now()): void {
  if (goal.runStartedAt) goal.usedMs += workedSince(goal.runStartedAt, until);
  goal.runStartedAt = undefined;
  goal.wait = undefined;
}

/** Starts the clock of a run. A clock still open is closed at its last mark first: the time after that mark was not known to be worked. */
export function startRunClock(goal: GoalRecord, now = Date.now()): void {
  if (goal.runStartedAt) closeRunTime(goal, goal.updatedAt);
  goal.runStartedAt = now;
}

/** Writes the time worked so far into the total, and keeps the clock running from `now`. Used on each heartbeat, so a stored record shows the time worked. */
export function checkpointRunTime(goal: GoalRecord, now = Date.now()): void {
  if (!goal.runStartedAt) return;
  closeRunTime(goal, now);
  goal.runStartedAt = now;
}

/** What the page and the run's events carry: the record without the stored request. */
export function goalView(goal: GoalRecord) {
  return {
    condition: goal.condition, status: goal.status, note: goal.note, maxMs: goal.maxMs, usedMs: Math.min(goal.maxMs, goal.maxMs - goalTimeLeft(goal)),
    /** Outage waiting, shown apart from the working time (it is not counted in usedMs). */
    outageMs: goal.outageMs ?? 0,
    /** Working time of the earlier allowances of this goal, shown apart ("4 h worked before"). */
    workedBeforeMs: goal.historyMs ?? 0,
    checkCount: goal.checkCount, lastCheck: goal.checks.at(-1), neverChecked: neverChecked(goal), runId: goal.runId, updatedAt: goal.updatedAt,
    ...(goal.mission ? { mission: missionView(goal.checklist ?? [], goal.mission) } : {}),
  };
}

/** True when no check of the goal has run: neither a judged check nor one of the mission's checks beside the work (W1, "never checked"). */
export function neverChecked(goal: GoalRecord): boolean {
  return goal.checkCount === 0 && !goal.mission?.checks.some((check) => check.last !== undefined);
}

const ROUNDS_VIEWED = 12;

/** The mission document's facts for a page or a phone, short enough to travel with every event. */
function missionView(doneWhen: string[], mission: GoalMission) {
  const unmet = new Set(mission.unmet);
  return {
    /** The document in the project. */
    file: mission.file,
    doneWhen: doneWhen.map((text, index) => ({ text: text.slice(0, 400), state: mission.unmet === undefined ? ('waiting' as const) : unmet.has(index + 1) ? ('open' as const) : ('shown' as const) })),
    checks: mission.checks.map((check) => ({ command: check.command.slice(0, 200), by: check.by, result: check.last?.result, at: check.last?.at })),
    /** Found on the way. */
    items: mission.items.map((item) => ({ ...item, text: item.text.slice(0, 300) })),
    outOfScope: mission.outOfScope.map((text) => text.slice(0, 300)),
    rounds: mission.rounds.slice(-ROUNDS_VIEWED).map((round) => ({ ...round, note: round.note.slice(0, 300) })),
    roundCount: mission.roundCount,
  };
}
export type MissionView = ReturnType<typeof missionView>;
export type GoalView = ReturnType<typeof goalView>;
