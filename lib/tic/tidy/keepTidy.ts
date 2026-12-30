/**
 * "Keep it tidy": one yes creates a standing rule for one folder. Later runs sort only the files that arrived after that yes,
 * with the same groups, inside that folder, and never anywhere else. Each run is a normal tidy-up, so undo still works.
 * This is the only path that runs a plan without asking each time; `tidy_apply` still asks for every plan.
 */
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inTurn } from '../store';
import { applyPlan, type ApplyHooks } from './apply';
import { savePlan, tidyDir } from './journal';
import { planFolder } from './planFolder';
import { guardFolder, scanFolder } from './scan';

export interface KeepTidyRule {
  id: string;
  root: string;
  leaveOut: string[];
  /** What was in the folder when the person said yes. Those names are never sorted by this rule. */
  baseline: string[];
  /** Digest of the folder and the groups left out: a change to either means a new yes. */
  digest: string;
  createdAt: number;
  stopped?: boolean;
  /** Paused by the person: kept, but not run until resumed. */
  paused?: boolean;
  /** When a scheduled run last looked at the folder. */
  lastRunAt?: number;
}

/** A rule is looked at this often at most. */
export const KEEP_TIDY_EVERY_MS = 15 * 60_000;

export const rulesFile = () => path.join(tidyDir(), 'keep-tidy.json');

/** The part of a rule the person approved, as one string. */
export function digestOf(root: string, leaveOut: string[]): string {
  return createHash('sha256').update(JSON.stringify({ root: path.resolve(root), leaveOut: [...leaveOut].sort(), depth: 0 })).digest('hex');
}

/** Every read-change-write of the rules goes through this, one at a time. */
const LOCK_KEY = 'tidy.keep-tidy.rules';
const locked = <T>(work: () => Promise<T>): Promise<T> => inTurn(LOCK_KEY, work);

/** The rules as saved. A missing file is no rules; a file that cannot be read is an error, never an empty list. */
export async function readRules(): Promise<KeepTidyRule[]> {
  let text: string;
  try {
    text = await readFile(rulesFile(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('The keep-tidy rules cannot be read, so nothing was changed. Check the file in Tic’s folder.');
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) throw new Error('not a list');
    return parsed as KeepTidyRule[];
  } catch {
    throw new Error('The keep-tidy rules file is damaged, so nothing was changed. It is kept as it is for you to check.');
  }
}

async function writeRules(rules: KeepTidyRule[]): Promise<void> {
  await mkdir(path.dirname(rulesFile()), { recursive: true });
  const temp = `${rulesFile()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(rules));
  await rename(temp, rulesFile());
}

/** Whether a rule is still on, read fresh: a Stop or a Pause given during a run is seen before the next step. */
async function stillOn(id: string): Promise<boolean> {
  const rule = (await readRules()).find((item) => item.id === id);
  return rule !== undefined && rule.stopped !== true && rule.paused !== true;
}

/** Starts a rule after the yes. The folder is checked by the same guards as a tidy-up. */
export async function createKeepTidy(folder: string, leaveOut: string[], home: string, now: number): Promise<KeepTidyRule> {
  const refusal = await guardFolder(folder, home);
  if (refusal) throw new Error(refusal);
  const scanned = await scanFolder(folder);
  const baseline = [...scanned.files.map((item) => item.name), ...scanned.folders.map((item) => item.name), ...scanned.skipped.map((item) => item.name)];
  const rule: KeepTidyRule = {
    id: createHash('sha256').update(`${folder}${now}${Math.random()}`).digest('hex').slice(0, 8),
    root: path.resolve(folder),
    leaveOut: [...leaveOut],
    baseline,
    digest: digestOf(folder, leaveOut),
    createdAt: now,
  };
  await locked(async () => writeRules([...(await readRules()), rule]));
  return rule;
}

/** Pauses or resumes a live rule. A stopped rule cannot be resumed: its record stays, and a new yes makes a new rule. */
export async function setKeepTidyPaused(id: string, paused: boolean): Promise<boolean> {
  return locked(async () => {
    const rules = await readRules();
    const rule = rules.find((item) => item.id === id);
    if (!rule || rule.stopped) return false;
    await writeRules(rules.map((item) => (item.id === id ? { ...item, paused } : item)));
    return true;
  });
}

export async function stopKeepTidy(id: string): Promise<boolean> {
  return locked(async () => {
    const rules = await readRules();
    if (!rules.some((item) => item.id === id)) return false;
    await writeRules(rules.map((item) => (item.id === id ? { ...item, stopped: true } : item)));
    return true;
  });
}

/** One run of a rule: sorts the new files in its folder, or reports that there were none. Refuses when the rule no longer matches. */
export async function runKeepTidy(rule: KeepTidyRule, home: string, now: number, hooks: ApplyHooks = {}): Promise<{ text: string; runId?: string }> {
  if (rule.stopped) return { text: `Keep-tidy for ${path.basename(rule.root)} is stopped.` };
  // A folder that is gone or cannot be read is a problem for this rule only: it is said once by the caller, not a silent no-op.
  const folder = await lstat(rule.root).catch(() => null);
  if (!folder?.isDirectory()) throw new Error(`The folder ${path.basename(rule.root)} is gone or cannot be read.`);
  if (digestOf(rule.root, rule.leaveOut) !== rule.digest) throw new Error(`The rule no longer matches what was approved, so say yes again to keep it.`);
  const { plan } = await planFolder(rule.root, { now, home, hash: true, leaveOut: rule.leaveOut, ignore: rule.baseline, onlyFiles: true });
  const all = [...plan.moves, ...plan.duplicates];
  // Defence in depth: every step must stay inside the approved folder, whatever the planner was given.
  const inside = (relative: string) => {
    const full = path.resolve(rule.root, relative);
    return full.startsWith(`${rule.root}${path.sep}`);
  };
  if (!all.every((move) => inside(move.from) && inside(move.to))) return { text: 'A step would leave the folder, so nothing was moved.' };
  if (all.length === 0) return { text: `Nothing new to tidy in ${path.basename(rule.root)}.` };
  await savePlan(plan);
  // Looked at again before each file: a Stop given during the run is not lost.
  const report = await applyPlan(plan.id, { now, ...hooks, stillWanted: async () => (await stillOn(rule.id)) && ((await hooks.stillWanted?.()) !== false) });
  return { text: `Tidied ${report.moved} new files in ${path.basename(rule.root)}. Reply Put it back to undo.`, runId: report.runId };
}

/**
 * Runs every live rule that is due. Returns only the runs that moved something, one line each. The rules are read and
 * written under the lock, one change at a time; the run itself is not held under it, so a Stop or a new rule is never
 * overwritten by the time stamps written afterwards.
 */
/** The problem each rule last reported, so the same problem is said once, not on every pass. Cleared when the rule runs again. */
const ruleProblems = new Map<string, string>();

export async function runKeepTidyDue(home: string, now: number, hooks: ApplyHooks = {}): Promise<string[]> {
  const due = await locked(async () => (await readRules()).filter((rule) => !rule.stopped && rule.paused !== true && (rule.lastRunAt === undefined || now - rule.lastRunAt >= KEEP_TIDY_EVERY_MS)));
  const lines: string[] = [];
  for (const rule of due) {
    // A rule fails alone: its problem is said once, it waits for its next time, and the rules after it still run.
    try {
      const result = await runKeepTidy(rule, home, now, hooks);
      ruleProblems.delete(rule.id);
      if (result.runId) lines.push(result.text);
    } catch (error) {
      const message = `Keep-tidy for ${path.basename(rule.root)} could not run: ${(error as Error).message} It will try again at its next time.`;
      if (ruleProblems.get(rule.id) !== message) {
        ruleProblems.set(rule.id, message);
        lines.push(message);
      }
    }
    await locked(async () => {
      const rules = await readRules();
      const current = rules.find((item) => item.id === rule.id);
      if (!current) return;
      current.lastRunAt = now;
      await writeRules(rules);
    });
  }
  return lines;
}

/** The rules-file problem last reported: said once, not on every pass. */
let rulesProblem: string | undefined;

/** The gates a scheduled pass must respect before it moves anything. */
export interface KeepTidyGate {
  paused(): Promise<boolean>;
  quiet(): Promise<boolean>;
}

/** One pass of the scheduler's timer for keep-tidy: nothing while paused or in quiet hours, one line per run that moved files. */
export async function keepTidyPass(home: string, now: number, gate: KeepTidyGate, report: (line: string) => Promise<void>): Promise<number> {
  if (await gate.paused()) return 0;
  if (await gate.quiet()) return 0;
  let lines: string[];
  try {
    lines = await runKeepTidyDue(home, now);
    rulesProblem = undefined;
  } catch (error) {
    // Unreadable rules are never replaced: nothing runs. The person is told once, and again only if the problem changes.
    const message = (error as Error).message;
    if (message !== rulesProblem) {
      rulesProblem = message;
      await report(message);
    }
    return 0;
  }
  for (const line of lines) await report(line);
  return lines.length;
}
