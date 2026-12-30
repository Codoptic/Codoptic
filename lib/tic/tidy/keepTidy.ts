/**
 * "Keep it tidy": one yes creates a standing rule for one folder. Later runs sort only the files that arrived after that yes,
 * with the same groups, inside that folder, and never anywhere else. Each run is a normal tidy-up, so undo still works.
 * This is the only path that runs a plan without asking each time; `tidy_apply` still asks for every plan.
 */
import { createHash } from 'node:crypto';
import { readFile, rename, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { applyPlan } from './apply';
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
  /** When a scheduled run last looked at the folder. */
  lastRunAt?: number;
}

/** A rule is looked at this often at most. */
export const KEEP_TIDY_EVERY_MS = 15 * 60_000;

const rulesFile = () => path.join(tidyDir(), 'keep-tidy.json');

/** The part of a rule the person approved, as one string. */
export function digestOf(root: string, leaveOut: string[]): string {
  return createHash('sha256').update(JSON.stringify({ root: path.resolve(root), leaveOut: [...leaveOut].sort(), depth: 0 })).digest('hex');
}

export async function readRules(): Promise<KeepTidyRule[]> {
  try {
    return JSON.parse(await readFile(rulesFile(), 'utf8')) as KeepTidyRule[];
  } catch {
    return [];
  }
}

async function writeRules(rules: KeepTidyRule[]): Promise<void> {
  await mkdir(path.dirname(rulesFile()), { recursive: true });
  const temp = `${rulesFile()}.tmp`;
  await writeFile(temp, JSON.stringify(rules));
  await rename(temp, rulesFile());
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
  await writeRules([...(await readRules()), rule]);
  return rule;
}

export async function stopKeepTidy(id: string): Promise<boolean> {
  const rules = await readRules();
  const target = rules.find((item) => item.id === id);
  if (!target) return false;
  await writeRules(rules.map((item) => (item.id === id ? { ...item, stopped: true } : item)));
  return true;
}

/** One run of a rule: sorts the new files in its folder, or reports that there were none. Refuses when the rule no longer matches. */
export async function runKeepTidy(rule: KeepTidyRule, home: string, now: number): Promise<{ text: string; runId?: string }> {
  if (rule.stopped) return { text: `Keep-tidy for ${path.basename(rule.root)} is stopped.` };
  if (digestOf(rule.root, rule.leaveOut) !== rule.digest) return { text: `The rule for ${path.basename(rule.root)} no longer matches what was approved, so say yes again to keep it.` };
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
  const report = await applyPlan(plan.id, { now });
  return { text: `Tidied ${report.moved} new files in ${path.basename(rule.root)}. Say "undo that" to put them back.`, runId: report.runId };
}

/** Runs every live rule that is due. Returns only the runs that moved something, one line each. */
export async function runKeepTidyDue(home: string, now: number): Promise<string[]> {
  const rules = await readRules();
  const lines: string[] = [];
  for (const rule of rules) {
    if (rule.stopped) continue;
    if (rule.lastRunAt !== undefined && now - rule.lastRunAt < KEEP_TIDY_EVERY_MS) continue;
    const result = await runKeepTidy(rule, home, now);
    if (result.runId) lines.push(result.text);
    rule.lastRunAt = now;
  }
  await writeRules(rules);
  return lines;
}

/** The gates a scheduled pass must respect before it moves anything. */
export interface KeepTidyGate {
  paused(): Promise<boolean>;
  quiet(): Promise<boolean>;
}

/** One pass of the scheduler's timer for keep-tidy: nothing while paused or in quiet hours, one line per run that moved files. */
export async function keepTidyPass(home: string, now: number, gate: KeepTidyGate, report: (line: string) => Promise<void>): Promise<number> {
  if (await gate.paused()) return 0;
  if (await gate.quiet()) return 0;
  const lines = await runKeepTidyDue(home, now);
  for (const line of lines) await report(line);
  return lines.length;
}
