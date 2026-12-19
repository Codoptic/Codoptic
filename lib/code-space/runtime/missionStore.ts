import { promises as fs } from 'node:fs';
import { projectStatePath } from '../projectStateDir';
import { writeFileAtomic } from './atomicWrite';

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
const MISSION_ID = /^[A-Za-z0-9_-]{1,120}$/;

export interface MissionBudget {
  turnsUsed: number;
  spendUsd: number;
  wallMsUsed: number;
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
  updatedAt: number;
  seq: number;
}

export interface MissionLimits {
  turnsMax?: number;
  spendMaxUsd?: number;
  wallMsMax?: number;
}

export function missionFile(projectRoot: string, missionId: string): string {
  if (!MISSION_ID.test(missionId)) throw new Error(`Invalid mission id: ${missionId.slice(0, 40)}`);
  return projectStatePath(projectRoot, 'missions', missionId, 'mission.json');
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
    budget: { turnsUsed: 0, spendUsd: 0, wallMsUsed: 0 },
    updatedAt: 0,
    seq: 0,
  };
}

async function quarantine(file: string): Promise<void> {
  await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined);
}

export async function loadMission(projectRoot: string, missionId: string): Promise<MissionRecord | null> {
  const file = missionFile(projectRoot, missionId);
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(raw) as MissionRecord;
    if (parsed?.version !== 1 || typeof parsed.id !== 'string') throw new Error('unexpected shape');
    return parsed;
  } catch {
    await quarantine(file);
    return null;
  }
}

const queues = new Map<string, Promise<unknown>>();

/** Applies one mutator to the mission and writes it atomically. Updates for one mission run one at a time. */
export async function updateMission(
  projectRoot: string,
  missionId: string,
  mutate: (mission: MissionRecord) => void,
): Promise<MissionRecord> {
  const file = missionFile(projectRoot, missionId);
  const previous = queues.get(file) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(async () => {
    const mission = (await loadMission(projectRoot, missionId)) ?? emptyMission(missionId);
    mutate(mission);
    mission.goal = mission.goal ? clipGoal(mission.goal) : mission.goal;
    mission.decisions = mission.decisions.slice(-LIST_CAP);
    mission.directions = mission.directions.slice(-LIST_CAP);
    mission.rejections = mission.rejections.slice(-LIST_CAP);
    mission.blockers = mission.blockers.slice(-LIST_CAP);
    mission.seq += 1;
    mission.updatedAt = Date.now();
    await writeFileAtomic(file, `${JSON.stringify(mission, null, 2)}\n`);
    return mission;
  });
  const tail = run.catch(() => undefined);
  queues.set(file, tail);
  void tail.then(() => {
    if (queues.get(file) === tail) queues.delete(file);
  });
  return run;
}

/** The block re-read after every compaction and on resume. Every field a model must not lose is in it. */
export function formatMissionBlock(mission: MissionRecord, limits: MissionLimits = {}): string {
  const list = (items: string[]) => (items.length ? items.map((item) => `- ${item}`).join('\n') : '- none');
  const budget = mission.budget;
  const lines = [
    'Mission state (durable record, re-read after every compaction; trust it over memory):',
    `Goal (original brief):\n${mission.goal || '(not recorded)'}`,
    `Decisions and directions:\n${list([...mission.decisions, ...mission.directions])}`,
    `Declined by the user (do not retry unless they ask):\n${list(mission.rejections)}`,
    `Open blockers:\n${list(mission.blockers)}`,
    `Budget used so far (whole mission): turns ${budget.turnsUsed}${limits.turnsMax ? ` of ${limits.turnsMax}` : ''}${limits.spendMaxUsd ? `; spend $${budget.spendUsd.toFixed(2)} of $${limits.spendMaxUsd}` : ''}${limits.wallMsMax ? `; wall clock ${Math.round(budget.wallMsUsed / 1000)} s of ${Math.round(limits.wallMsMax / 1000)} s` : ''}.`,
  ];
  return lines.join('\n');
}
