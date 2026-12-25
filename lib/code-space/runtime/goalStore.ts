import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from './atomicWrite';
import { withFileLock } from './fileLock';
import { AgentRuntimeRequestSchema, type AgentRuntimeRequest } from './run/schemas';

/**
 * A goal: a finish condition the person sets, which a separate model checks each time the agent stops. The record is on
 * disk, so a goal outlives the process: a server that stopped part-way starts the run again (goalResume.ts). One goal per
 * session; a new one replaces it.
 */

/**
 * active: a run is working on it. waiting: the run stopped for the person (a question, an approval, a missing key).
 * met: the check passed. stopped: the person pressed Stop. out_of_time, stalled and failed say why it ended without being met.
 */
export type GoalStatus = 'active' | 'waiting' | 'met' | 'stopped' | 'out_of_time' | 'stalled' | 'failed';

export interface GoalCheck {
  at: number;
  met: boolean;
  /** What the check found: what shows the condition holds, or what is still missing. */
  reason: string;
}

export interface GoalRecord {
  version: 1;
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
  runId?: string;
  checks: GoalCheck[];
  checkCount: number;
  /** The checklist the judge derived from the condition on the first check (R1, R2...). Kept, so later checks judge the same items. */
  checklist?: string[];
  /** Restarts after a server stop since the run last completed a turn. */
  restartsWithoutProgress: number;
  /** The request that started it, without its key: what a restart runs again. */
  request: Omit<AgentRuntimeRequest, 'apiKey'>;
}

const HOUR = 60 * 60_000;
export const DEFAULT_GOAL_HOURS = 24;
export const MAX_GOAL_HOURS = 7 * 24;
const CHECKS_KEPT = 50;
const CONDITION_CHARS = 8_000;

const RecordSchema = z.object({
  version: z.literal(1),
  sessionId: z.string(),
  projectRoot: z.string(),
  condition: z.string(),
  status: z.enum(['active', 'waiting', 'met', 'stopped', 'out_of_time', 'stalled', 'failed']),
  note: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  maxMs: z.number(),
  usedMs: z.number(),
  runStartedAt: z.number().optional(),
  runId: z.string().optional(),
  checks: z.array(z.object({ at: z.number(), met: z.boolean(), reason: z.string() })),
  checkCount: z.number(),
  checklist: z.array(z.string()).optional(),
  restartsWithoutProgress: z.number(),
  request: AgentRuntimeRequestSchema.omit({ apiKey: true }),
});

export function goalDir(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_goals');
}

function goalFile(sessionId: string): string {
  return path.join(goalDir(), `${createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}.json`);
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

/** The text after `/goal`, or null when the message is not that command. */
export function goalCommand(text: string): string | null {
  const match = /^\/goal(?:\s+([\s\S]*))?$/.exec(text.trim());
  return match ? (match[1] ?? '').trim() : null;
}

export async function loadGoal(sessionId: string): Promise<GoalRecord | null> {
  try {
    const parsed = RecordSchema.safeParse(JSON.parse(await fs.readFile(goalFile(sessionId), 'utf8')));
    return parsed.success && parsed.data.sessionId === sessionId ? (parsed.data as GoalRecord) : null;
  } catch {
    return null;
  }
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
  await writeFileAtomic(goalFile(goal.sessionId), `${JSON.stringify(next, null, 2)}\n`);
  await fs.chmod(goalFile(goal.sessionId), 0o600).catch(() => undefined);
  return next;
}

export async function createGoal(input: { condition: string; maxMs: number; root: string; request: AgentRuntimeRequest }): Promise<GoalRecord> {
  const { apiKey: _key, ...request } = input.request;
  const now = Date.now();
  return write({
    version: 1, sessionId: request.sessionId, projectRoot: input.root, condition: input.condition, status: 'active', createdAt: now, updatedAt: now,
    maxMs: input.maxMs, usedMs: 0, checks: [], checkCount: 0, restartsWithoutProgress: 0, request,
  });
}

/** Applies one change to the session's goal. Null when there is none. */
export async function updateGoal(sessionId: string, change: (goal: GoalRecord) => void): Promise<GoalRecord | null> {
  await fs.mkdir(goalDir(), { recursive: true });
  return withFileLock(goalFile(sessionId), async () => {
    const goal = await loadGoal(sessionId);
    if (!goal) return null;
    change(goal);
    return write(goal);
  });
}

/** Working time left, counting the current run up to `now`. */
export function goalTimeLeft(goal: GoalRecord, now = Date.now()): number {
  return goal.maxMs - goal.usedMs - (goal.runStartedAt ? Math.max(0, now - goal.runStartedAt) : 0);
}

/** Moves the current run's time into the total. `until` is when it was last working (a restart does not count the time it was down). */
export function closeRunTime(goal: GoalRecord, until = Date.now()): void {
  if (goal.runStartedAt) goal.usedMs += Math.max(0, until - goal.runStartedAt);
  goal.runStartedAt = undefined;
}

/** What the page and the run's events carry: the record without the stored request. */
export function goalView(goal: GoalRecord) {
  return {
    condition: goal.condition, status: goal.status, note: goal.note, maxMs: goal.maxMs, usedMs: goal.maxMs - goalTimeLeft(goal),
    checkCount: goal.checkCount, lastCheck: goal.checks.at(-1), runId: goal.runId, updatedAt: goal.updatedAt,
  };
}
export type GoalView = ReturnType<typeof goalView>;
