/**
 * Which plan a "Tidy up" means. Each plan waiting for a yes is named by its folder, as the button shows it: "Tidy up Downloads".
 * The name is the folder's own name, with more of its path when another waiting plan has the same name. A Tidy up that names no
 * folder applies the plan when only one waits; when more wait it moves nothing and asks which one. No plan number is ever shown.
 */
import path from 'node:path';
import { indexedPlans, type IndexedPlan } from './journal';

export const TIDY_UP = 'Tidy up';
export const ALREADY_DONE = 'That tidy-up is already done, so nothing was moved.';

/** A folder's name for the person: its own name, or its path inside the home folder when another waiting plan shares the name. */
export function folderNames(entries: IndexedPlan[], home: string): Map<string, string> {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(path.basename(entry.root).toLowerCase(), (counts.get(path.basename(entry.root).toLowerCase()) ?? 0) + 1);
  const names = new Map<string, string>();
  for (const entry of entries) {
    const own = path.basename(entry.root);
    const shared = (counts.get(own.toLowerCase()) ?? 0) > 1;
    names.set(entry.planId, shared ? pathInHome(entry.root, home) : own);
  }
  return names;
}

/** The folder's path inside the home folder, with forward slashes, or the full path when it is outside. */
export function pathInHome(root: string, home: string): string {
  const relative = path.relative(home, root);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : root;
}

/** The button text for a plan's folder. */
export const buttonFor = (name: string): string => `${TIDY_UP} ${name}`;

/** Every way the person might name a waiting plan's folder, lower case. */
function keysOf(entry: IndexedPlan, name: string, home: string): string[] {
  return [name, path.basename(entry.root), pathInHome(entry.root, home), entry.root].map((key) => key.toLowerCase().replace(/\/+$/, ''));
}

export type PickedPlan = { ok: true; planId: string } | { ok: false; text: string; options?: string[] };

/**
 * The plan a Tidy up means. A plan id given directly (internal, for tests and the card) is used as it is. A folder name picks the plan
 * for that folder. With no folder: one waiting plan is applied, and more than one means nothing moves and the person is asked which.
 */
export async function pickPlan(input: { plan?: unknown; folder?: unknown }, home: string): Promise<PickedPlan> {
  if (typeof input.plan === 'string' && input.plan) return { ok: true, planId: input.plan };
  const all = await indexedPlans();
  // Plans waiting for a yes, and runs a restart cut off: Finish resumes those.
  const waiting = all.filter((item) => !item.applied || item.cutOff).map((item) => item.entry);
  const names = folderNames(waiting, home);
  const folder = typeof input.folder === 'string' ? input.folder.trim().toLowerCase().replace(/\/+$/, '') : '';
  const anyApplied = all.some((item) => item.applied);

  if (folder) {
    const matches = waiting.filter((entry) => keysOf(entry, names.get(entry.planId) ?? '', home).includes(folder));
    if (matches.length === 1) return { ok: true, planId: matches[0]!.planId };
    if (matches.length > 1) {
      const options = matches.map((entry) => buttonFor(names.get(entry.planId) ?? ''));
      return { ok: false, text: `Two plans match ${folder}. Say which one: ${options.join(' or ')}.`, options };
    }
    const done = all.some((item) => item.applied && keysOf(item.entry, path.basename(item.entry.root), home).includes(folder));
    if (done) return { ok: false, text: ALREADY_DONE };
    return { ok: false, text: `No tidy plan waits for ${folder}. Plan that folder again.` };
  }

  if (waiting.length === 1) return { ok: true, planId: waiting[0]!.planId };
  if (waiting.length === 0) return { ok: false, text: anyApplied ? ALREADY_DONE : 'No tidy plan waits. Plan the folder again.' };
  const options = waiting.map((entry) => buttonFor(names.get(entry.planId) ?? ''));
  return { ok: false, text: `Two or more tidy plans wait. Nothing was moved. Say which one: ${options.join(' or ')}.`, options };
}

/** The name a plan's button shows, from the waiting plans as they are now. */
export async function nameOfPlan(planId: string, home: string): Promise<string> {
  const waiting = (await indexedPlans()).filter((item) => !item.applied || item.cutOff).map((item) => item.entry);
  const found = waiting.find((entry) => entry.planId === planId);
  return found ? (folderNames(waiting, home).get(planId) ?? path.basename(found.root)) : '';
}
