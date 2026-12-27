import path from 'node:path';
import { processShared } from '@/lib/processShared';
import type { CodeAgentContext } from './tools/context';

/**
 * Whose lines are whose, when two conversations work in one folder.
 *
 * Tried live on 27 Dec 2026: two runs were asked for different functions in one file. Every overlapping edit was refused as
 * stale, as it should be. Then one run saw functions it had not written, took them for its own leftovers, ran
 * `git checkout` on the tests and edited the functions away. Both runs reported success. Nothing had told it that
 * someone else was working there. So each session's added lines are kept while it is recent, and an edit or a command
 * that takes them out is stopped once, with the reason; done again, it goes through, because the person may want it.
 */
interface Share {
  /** What that session was asked, to name it by. */
  request: string;
  at: number;
  lines: Set<string>;
}

const REMEMBERED_MS = 12 * 60 * 60_000;
const MAX_FILES = 2_000;
/** A brace or an `else` alone belongs to nobody. */
const MIN_LINE_CHARS = 6;

/** Absolute path -> session id -> what it added there. */
const shares = processShared('othersWork.shares', () => new Map<string, Map<string, Share>>());

const linesOf = (text: string) => new Set(text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length >= MIN_LINE_CHARS));
/** Words and operators. Brackets, commas and semicolons come and go when a line is only laid out anew. */
const wordsOf = (text: string) => text.match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$;,(){}]+/gu) ?? [];
const inOrder = (words: string[], all: string[]) => {
  let at = 0;
  for (const word of all) if (word === words[at]) at += 1;
  return at === words.length;
};
const missingFrom = (from: Set<string>, other: Set<string>) => [...from].filter((line) => !other.has(line));

/** Records what this session's write added to a file, and forgets lines it took out. */
export function noteWork(ctx: CodeAgentContext, file: string, before: string, after: string): void {
  const key = path.resolve(ctx.root, file);
  const was = linesOf(before);
  const is = linesOf(after);
  const bySession = shares.get(key) ?? new Map<string, Share>();
  const mine = bySession.get(ctx.sessionId) ?? { request: '', at: 0, lines: new Set<string>() };
  mine.request = (ctx.userRequest ?? mine.request).replace(/\s+/g, ' ').trim().slice(0, 140);
  mine.at = Date.now();
  for (const line of missingFrom(is, was)) mine.lines.add(line);
  bySession.set(ctx.sessionId, mine);
  const gone = missingFrom(was, is);
  for (const [session, share] of bySession) {
    for (const line of gone) share.lines.delete(line);
    if (!share.lines.size || Date.now() - share.at >= REMEMBERED_MS) bySession.delete(session);
  }
  // Newest last, so the oldest file is the one forgotten.
  shares.delete(key);
  if (bySession.size) shares.set(key, bySession);
  if (shares.size > MAX_FILES) shares.delete(shares.keys().next().value!);
}

function othersIn(ctx: CodeAgentContext, file: string): Array<[string, Share]> {
  return [...(shares.get(path.resolve(ctx.root, file)) ?? [])].filter(([session, share]) => session !== ctx.sessionId && Date.now() - share.at < REMEMBERED_MS);
}

export interface TakenOut {
  file: string;
  session: string;
  request: string;
  lines: string[];
}

/**
 * Another session's lines that a change takes out of a file. A line that was only extended is not taken out: its words
 * and operators are all still in the lines the change adds, in the same order (an import with one more name, a reformatted call).
 */
export function takesOut(ctx: CodeAgentContext, file: string, before: string, after: string): TakenOut[] {
  const others = othersIn(ctx, file);
  if (!others.length) return [];
  const was = linesOf(before);
  const is = linesOf(after);
  const gone = new Set(missingFrom(was, is));
  if (!gone.size) return [];
  const added = missingFrom(is, was).flatMap(wordsOf);
  return others.flatMap(([session, share]) => {
    const lines = [...share.lines].filter((line) => gone.has(line) && !inOrder(wordsOf(line), added));
    return lines.length ? [{ file, session, request: share.request, lines }] : [];
  });
}

/** Leaves out what this run was already told about once: sent again, the change is meant. */
export function notYetTold(ctx: CodeAgentContext, found: TakenOut[]): TakenOut[] {
  const told = (ctx.toldOfOthers ??= new Set());
  const key = (item: TakenOut, line: string) => `out:${item.file}:${item.session}:${line}`;
  // Line by line: leave to take out one function is not leave to take out the next.
  const fresh = found.map((item) => ({ ...item, lines: item.lines.filter((line) => !told.has(key(item, line))) })).filter((item) => item.lines.length);
  for (const item of fresh) for (const line of item.lines) told.add(key(item, line));
  return fresh;
}

const named = (request: string) => (request ? ` (asked: "${request}")` : '');

export function takenOutMessage(found: TakenOut[]): string {
  return found
    .map((item) => `${item.file}, from another conversation working in this folder${named(item.request)}:\n${item.lines.slice(0, 8).map((line) => `  ${line.slice(0, 160)}`).join('\n')}${item.lines.length > 8 ? `\n  and ${item.lines.length - 8} more lines` : ''}`)
    .join('\n');
}

/** For a file just read or found changed: who else has work in it. Empty when nobody has. */
export function othersNote(ctx: CodeAgentContext, file: string): string {
  const others = othersIn(ctx, file);
  if (!others.length) return '';
  return `\n\n[Another conversation is working in this folder too and has added lines to ${file}${named(others.at(-1)![1].request)}. What you did not write there is its work, not a leftover: keep it, and build beside it.]`;
}
