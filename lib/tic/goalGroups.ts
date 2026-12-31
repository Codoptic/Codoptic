/**
 * "Ten for each month": how many files of a folder say each month, against what the goal asks. Nothing is asked unless the goal
 * says it in these words and the files themselves have a line with that name ("Month: September").
 *
 * On 31 Dec 2026 a goal was called done with nine ledgers for September and eleven for December. Every sum was right, so every
 * other check held, and the reader of the evidence believed Tic's word that the count had been put right.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { countOf } from './goalCount';

const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const EACH = new RegExp(`\\b(\\d{1,4}|${NUMBERS.slice(1).join('|')})\\s+(?:([a-z]+)\\s+)?(?:(?:for|in|from|of)\\s+(?:each|every)|per)\\s+([a-z]{3,20})\\b`, 'giu');
/** More out-of-place files than this are counted, not named. */
const NAMED = 8;

export interface EachRule { words: string; each: number; label: string }

/**
 * What the goal asks for each of something, in its own words, or null. "One row for each month" is about a table inside a report,
 * so a noun between the number and "for each" counts only when it is the thing that is one file each ("ten ledgers for each month").
 */
export function eachRuleOf(condition: string): EachRule | null {
  const thing = countOf(condition)?.noun.replace(/s$/u, '');
  const found = [...condition.matchAll(EACH)].find((match) => !match[2] || (thing && match[2].toLowerCase().replace(/s$/u, '') === thing));
  if (!found) return null;
  const each = /^\d/u.test(found[1]!) ? Number(found[1]) : NUMBERS.indexOf(found[1]!.toLowerCase());
  return each > 0 ? { words: found[0], each, label: found[3]!.toLowerCase() } : null;
}

/** What is wrong with the groups, in plain words with the files to change, or null when they are right or cannot be told. */
export async function groupProblem(condition: string, folder: string, dir: string): Promise<string | null> {
  const rule = eachRuleOf(condition);
  const full = path.resolve(folder, dir);
  if (!rule || !full.startsWith(path.resolve(folder) + path.sep)) return null;
  const names = (await readdir(full).catch(() => [] as string[])).filter((name) => !name.startsWith('.')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const line = new RegExp(`^\\s*${rule.label}\\s*:\\s*(\\S.*?)\\s*$`, 'imu');
  const files: Array<{ name: string; says: string }> = [];
  for (const name of names) {
    const says = line.exec(await readFile(path.join(full, name), 'utf8').catch(() => ''))?.[1];
    if (says) files.push({ name, says });
  }
  // The files must be the kind that says this: a stray one that does is not the set the goal speaks of.
  if (files.length < Math.max(3, names.length * 0.8)) return null;
  const counts = new Map<string, number>();
  for (const file of files) counts.set(file.says, (counts.get(file.says) ?? 0) + 1);
  const uneven = [...counts].filter(([, n]) => n !== rule.each);
  if (!uneven.length) return null;
  // In file order each run of N should say one thing; the odd ones in a run are the files to change.
  const odd: string[] = [];
  for (let at = 0; at < files.length; at += rule.each) {
    const run = files.slice(at, at + rule.each);
    const most = [...new Set(run.map((file) => file.says))].sort((a, b) => run.filter((f) => f.says === b).length - run.filter((f) => f.says === a).length)[0]!;
    if (run.filter((file) => file.says === most).length <= run.length / 2) return told();
    odd.push(...run.filter((file) => file.says !== most).map((file) => `${file.name} says ${file.says} among the ${most} ones`));
  }
  return told(odd);

  function told(places: string[] = []): string {
    const list = uneven.slice(0, 12).map(([says, n]) => `${n} for ${says}`).join(', ');
    const where = places.length && places.length <= NAMED ? ` ${places.join('; ')}.` : '';
    return `The goal asks for “${rule!.words}”, but ${dir} has ${list}.${where}`;
  }
}
