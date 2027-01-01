import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '../projectStateDir';
import { writeFileAtomic } from './atomicWrite';
import { withFileLock } from './fileLock';
import { processShared } from '@/lib/processShared';

/**
 * The durable mission record (long-horizon audit, group A). A mission is the work a session carries across
 * messages and compactions: its goal brief, the decisions and directions the user gave, what was declined, the
 * open blockers, and the budget used. It lives in the project's state folder, one file per mission, and is the
 * source the compaction summary and the post-compaction block read from, so none of it depends on the chat
 * thread surviving intact.
 *
 * Writes go through one queue per file. A failed mutator rejects only its own update (audit F3 pattern): the
 * next update still runs. Writes are atomic (temp file and rename). A file that cannot be parsed is moved aside
 * as `mission.json.corrupt-<time>` and treated as absent, instead of failing every later read.
 */

export const MISSION_GOAL_CHARS = 20_000;
const LIST_CAP = 60;
/** A folder name a mission id may use as it is. */
const SAFE_FOLDER = /^[A-Za-z0-9_-]{1,120}$/;
/** Any printable ASCII character but a space; separators and `..` are refused separately. */
const MISSION_ID_ALLOWED = /^[\x21-\x7e]{1,256}$/;

export interface MissionBudget {
  turnsUsed: number;
  spendUsd: number;
  wallMsUsed: number;
  /** Input and output tokens across every message, for every provider. Absent in a record written before this field. */
  tokensUsed?: number;
}

export interface MissionRecord {
  version: 1;
  id: string;
  /** The first brief, clipped head and tail, so the original requirements survive every compaction. */
  goal: string;
  acceptance: string[];
  /** Decisions and standing directions, oldest first. */
  decisions: string[];
  /** Each follow-up message the user sent after the brief. */
  directions: string[];
  /** Actions the user declined; they are not retried unless the user asks. */
  rejections: string[];
  /** What is failing now; replaced at each compaction. */
  blockers: string[];
  openQuestions: string[];
  budget: MissionBudget;
  /** Approaches turned down, each with the reason (W1; filled from "Rejected: X because Y" decisions, and W2's list). Oldest first. */
  ruledOut: RuledOut[];
  updatedAt: number;
  seq: number;
}

/** An approach that was tried or considered and dropped, and why. Kept so a later round does not go back to it. */
export interface RuledOut {
  approach: string;
  reason: string;
}

/**
 * The goal's own facts for the block: its time (worked, left, outage waiting, which is not counted) and its done-when list with each
 * item's state. Read when the block is written, so it is as current as the run's clock at that moment (W1).
 */
export interface GoalBlockFacts {
  maxMs: number;
  usedMs: number;
  leftMs: number;
  /** Time waited on a provider that could not answer. It is not counted in usedMs. */
  outageMs: number;
  doneWhen: Array<{ text: string; state: 'open' | 'shown' | 'waiting' }>;
  /** The goal's checks and the last result of each ("passed", "failed", "not run"), when one ran. */
  checks: Array<{ command: string; result?: string }>;
}

export interface MissionLimits {
  spendMaxUsd?: number;
  wallMsMax?: number;
  /** Tokens across the whole mission. Counts for every provider, including ones that record $0 (search F8). */
  tokensMax?: number;
  /** The goal's facts, when the run is a goal. A function, so the block reads the clock as it is when it is written. */
  goal?: () => GoalBlockFacts | undefined;
}

/**
 * Whole-mission limits, counted across every message in a session. Spend is per mission in US dollars (a provider that
 * is not billed by Codoptic records 0, so it never trips); time is the agent's own running time, not idle time between
 * messages. There is none unless one is set: work goes on until it is done.
 */
export function missionLimitsFromEnv(env: Record<string, string | undefined> = process.env): Pick<MissionLimits, 'spendMaxUsd' | 'wallMsMax' | 'tokensMax'> {
  const read = (name: string, fallback: number): number => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  const spend = read('CODE_SPACE_MAX_MISSION_USD', 0);
  const wall = read('CODE_SPACE_MAX_MISSION_MS', 0);
  const tokens = read('CODE_SPACE_MAX_MISSION_TOKENS', 0);
  return { ...(spend > 0 ? { spendMaxUsd: spend } : {}), ...(wall > 0 ? { wallMsMax: wall } : {}), ...(tokens > 0 ? { tokensMax: tokens } : {}) };
}

export const MISSION_ENTRY_CHARS = 1_000;

/** A short entry for the record: one line of at most `MISSION_ENTRY_CHARS` characters. */
export function clipEntry(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= MISSION_ENTRY_CHARS ? flat : `${flat.slice(0, MISSION_ENTRY_CHARS - 1)}…`;
}

/**
 * The folder a mission's record lives in. The mission id is the session id, and the browser names sessions
 * `session:<ms>:<rand>` (QA pass 3, QA-01), so the id is not used as a folder name directly: an id that is already a
 * safe folder name keeps it, so records written before this change are still found; any other id gets a readable
 * stem plus a hash of the whole id, so two ids that differ only in punctuation never share a record. Ids with a path
 * separator, `..`, a control character or a space, or longer than 256 characters, are refused outright.
 */
function missionFolder(missionId: string): string {
  if (!MISSION_ID_ALLOWED.test(missionId) || missionId.includes('..') || /[\\/]/.test(missionId)) {
    throw new Error(`Invalid mission id: ${JSON.stringify(missionId.slice(0, 40))}`);
  }
  if (SAFE_FOLDER.test(missionId)) return missionId;
  const stem = missionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  const digest = createHash('sha256').update(missionId).digest('hex').slice(0, 16);
  return `${stem}-h${digest}`;
}

export function missionFile(projectRoot: string, missionId: string): string {
  return projectStatePath(projectRoot, 'missions', missionFolder(missionId), 'mission.json');
}

/** Keeps the head and the tail of a long brief. A middle cut is marked, so the model knows the text was shortened. */
export function clipGoal(text: string): string {
  if (text.length <= MISSION_GOAL_CHARS) return text;
  const head = text.slice(0, MISSION_GOAL_CHARS - 4_000);
  const tail = text.slice(-3_500);
  return `${head}\n[brief clipped in the mission record; ${text.length - head.length - tail.length} characters cut from the middle]\n${tail}`;
}

function emptyMission(id: string): MissionRecord {
  return {
    version: 1,
    id,
    goal: '',
    acceptance: [],
    decisions: [],
    directions: [],
    rejections: [],
    blockers: [],
    openQuestions: [],
    budget: { turnsUsed: 0, spendUsd: 0, wallMsUsed: 0, tokensUsed: 0 },
    ruledOut: [],
    updatedAt: 0,
    seq: 0,
  };
}

async function quarantine(file: string): Promise<void> {
  await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined);
}

/** The mission record cannot be read and no earlier generation of it can either. Never treated as "no mission": the spend would restart at $0. */
export class MissionUnreadableError extends Error {
  constructor(missionId: string) {
    super(`The mission record for ${missionId.slice(0, 40)} cannot be read, and no earlier copy of it can either, so its spend limit cannot be checked. Start a new mission to continue.`);
    this.name = 'MissionUnreadableError';
  }
}

function parseMission(raw: string): MissionRecord | null {
  try {
    const parsed = JSON.parse(raw) as MissionRecord;
    return parsed?.version === 1 && typeof parsed.id === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

/** The previous generation of the record, written before each update. It is what a corrupt file falls back to. */
function previousFile(file: string): string {
  return `${file}.prev`;
}

/**
 * Null only when there is no mission yet. A file that cannot be read for any other reason, or that is corrupt with no
 * earlier copy, throws: returning null there made the whole-mission spend and wall limits start again from zero (QA H2, M1).
 */
export async function loadMission(projectRoot: string, missionId: string): Promise<MissionRecord | null> {
  const file = missionFile(projectRoot, missionId);
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const current = parseMission(raw);
  if (current) return current;
  // Corrupt. The previous generation keeps the spent totals, at most one update behind.
  const previousRaw = await fs.readFile(previousFile(file), 'utf8').catch(() => '');
  const previous = parseMission(previousRaw);
  if (!previous) throw new MissionUnreadableError(missionId);
  await quarantine(file);
  await writeFileAtomic(file, `${JSON.stringify(previous, null, 2)}\n`);
  return previous;
}

const queues = processShared('missionStore.queues', () => new Map<string, Promise<unknown>>());

/**
 * Takes what a compaction read from the thread into the record. The thread's list of ruled-out approaches replaces the record's: it
 * holds the same decisions, carries them through every compaction, and leaves out one that was tried again and then passed a check.
 */
export function takeWork(mission: MissionRecord, work: { openErrors: string[]; rejections: string[]; ruledOut: ReadonlyArray<RuledOut> }): void {
  mission.blockers = work.openErrors.slice(0, 20);
  for (const rejection of work.rejections) if (!mission.rejections.includes(rejection)) mission.rejections.push(rejection);
  mission.ruledOut = work.ruledOut.map(({ approach, reason }) => ({ approach, reason }));
}

/** Applies one mutator to the mission and writes it atomically. Updates for one mission run one at a time. */
export async function updateMission(
  projectRoot: string,
  missionId: string,
  mutate: (mission: MissionRecord) => void,
): Promise<MissionRecord> {
  const file = missionFile(projectRoot, missionId);
  const previous = queues.get(file) ?? Promise.resolve();
  // The queue orders this process's writers; the file lock orders them against another process on the same state folder.
  const run = previous.catch(() => undefined).then(() => withFileLock(file, async () => {
    const mission = (await loadMission(projectRoot, missionId)) ?? emptyMission(missionId);
    mutate(mission);
    mission.goal = mission.goal ? clipGoal(mission.goal) : mission.goal;
    mission.decisions = mission.decisions.slice(-LIST_CAP);
    mission.directions = mission.directions.slice(-LIST_CAP);
    mission.rejections = mission.rejections.slice(-LIST_CAP);
    mission.ruledOut = (mission.ruledOut ?? []).slice(-LIST_CAP);
    mission.blockers = mission.blockers.slice(-LIST_CAP);
    mission.openQuestions = mission.openQuestions.slice(-LIST_CAP);
    mission.seq += 1;
    mission.updatedAt = Date.now();
    // The generation being replaced, so a corrupt write can be recovered with its totals (QA M1).
    await fs.copyFile(file, previousFile(file)).catch(() => undefined);
    await writeFileAtomic(file, `${JSON.stringify(mission, null, 2)}\n`);
    // A readable view for the person. Nothing reads it back; losing it loses nothing.
    await writeFileAtomic(path.join(path.dirname(file), 'SUMMARY.md'), renderMissionSummary(mission)).catch(() => undefined);
    return mission;
  }));
  const tail = run.catch(() => undefined);
  queues.set(file, tail);
  void tail.then(() => {
    if (queues.get(file) === tail) queues.delete(file);
  });
  return run;
}

/** A readable view of the record for the person. Generated from `mission.json`; never read back by a resume or a prompt. */
export function renderMissionSummary(mission: MissionRecord, limits: MissionLimits = {}): string {
  const list = (items: string[]) => (items.length ? items.map((item) => `- ${item}`).join('\n') : '- none');
  const budget = mission.budget;
  return [
    `# Mission ${mission.id}`,
    '',
    'Generated from mission.json. A view only: edit nothing here, it is rewritten on every update and never read back.',
    '',
    `Updated: ${mission.updatedAt ? new Date(mission.updatedAt).toISOString() : 'never'}`,
    '',
    '## Goal',
    mission.goal || '(not recorded)',
    '',
    '## Decisions',
    list(mission.decisions),
    '',
    '## Directions from the user',
    list(mission.directions),
    '',
    '## Declined by the user',
    list(mission.rejections),
    '',
    '## Open blockers',
    list(mission.blockers),
    '',
    '## Open questions',
    list(mission.openQuestions),
    '',
    '## Budget used so far',
    `- turns ${budget.turnsUsed}`,
    `- spend $${budget.spendUsd.toFixed(2)}${limits.spendMaxUsd ? ` of $${limits.spendMaxUsd.toFixed(2)}` : ''}`,
    `- agent time ${Math.round(budget.wallMsUsed / 60_000)} min${limits.wallMsMax ? ` of ${Math.round(limits.wallMsMax / 60_000)} min` : ''}`,
    `- tokens ${(budget.tokensUsed ?? 0).toLocaleString('en-US')}${limits.tokensMax ? ` of ${limits.tokensMax.toLocaleString('en-US')}` : ''}`,
    '',
  ].join('\n');
}

export const MISSION_BLOCK_START = 'Mission state (durable record';

const minutes = (ms: number) => Math.round(ms / MINUTE_MS);
const MINUTE_MS = 60_000;

/** The goal's time and its standing advice, in plain words (W1). Empty for a run that is not a goal. */
function goalTimeLines(facts: GoalBlockFacts): string[] {
  const hours = Math.round((facts.maxMs / 3_600_000) * 10) / 10;
  const ends = new Date(Date.now() + Math.max(0, facts.leftMs)).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' });
  const left = Math.max(0, facts.leftMs) / facts.maxMs;
  const advice = left <= 0.1
    ? ['Less than a tenth of the time is left: start no new long work. Finish what is open, run the checks, and say what is still not shown.']
    : left <= 0.25 ? ['Less than a quarter of the time is left: start no new long work. Finish what is open and run the checks.'] : [];
  return [
    `Goal time (the whole goal): ${minutes(facts.usedMs)} min worked of ${hours} h; ${minutes(Math.max(0, facts.leftMs))} min left, so it ends about ${ends}. Time waiting on the model provider is not counted${facts.outageMs ? ` (${minutes(facts.outageMs)} min so far)` : ''}.`,
    ...advice,
  ];
}

const STATE_WORD: Record<GoalBlockFacts['doneWhen'][number]['state'], string> = { open: 'open', shown: 'shown', waiting: 'not judged yet' };

/** The block re-read after every compaction and on resume. Every field a model must not lose is in it. */
export function formatMissionBlock(mission: MissionRecord, limits: MissionLimits = {}): string {
  const list = (items: string[]) => (items.length ? items.map((item) => `- ${item}`).join('\n') : '- none');
  const budget = mission.budget;
  const facts = limits.goal?.();
  const doneWhen = facts?.doneWhen ?? [];
  const shown = doneWhen.filter((item) => item.state === 'shown').length;
  const lines = [
    `${MISSION_BLOCK_START}, re-read after every compaction; trust it over memory):`,
    `Goal (original brief):\n${mission.goal || '(not recorded)'}`,
    ...(facts ? goalTimeLines(facts) : []),
    // Left out for an ordinary run: its list is empty, and "none" there would read as a goal with nothing to show.
    ...(doneWhen.length ? [`Done when (${shown} of ${doneWhen.length} shown):\n${doneWhen.map((item, index) => `${index + 1}. ${item.text} — ${STATE_WORD[item.state]}`).join('\n')}`] : []),
    ...(facts?.checks.length ? [`Checks (the last result of each):\n${facts.checks.map((check) => `- ${check.command}: ${check.result ?? 'not run yet'}`).join('\n')}`] : []),
    `Decisions and directions:\n${list([...mission.decisions, ...mission.directions])}`,
    // Left out when there is none: "Declined by the user: none" was read as "declined by the user", and a new request was refused for it.
    ...(mission.rejections.length ? [`Single tool calls the person said no to (only those calls, not the work they were for; anything they ask for later is a yes):\n${list(mission.rejections)}`] : []),
    ...((mission.ruledOut ?? []).length ? [`Ruled out (tried and dropped, with why):\n${list((mission.ruledOut ?? []).map((item) => `${item.approach}: ${item.reason}`))}`] : []),
    `Open blockers:\n${list(mission.blockers)}`,
    `Open questions (ask the user or settle them; mark each resolved with record_decision once answered):\n${list(mission.openQuestions)}`,
    `Budget used so far (whole mission): turns ${budget.turnsUsed}${limits.spendMaxUsd ? `; spend $${budget.spendUsd.toFixed(2)} of $${limits.spendMaxUsd}` : ''}${limits.wallMsMax ? `; wall clock ${Math.round(budget.wallMsUsed / 1000)} s of ${Math.round(limits.wallMsMax / 1000)} s` : ''}.`,
  ];
  return lines.join('\n');
}
