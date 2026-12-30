/**
 * "You asked for exactly this": whether a delete, a move or an install that would otherwise ask was asked for by the person in
 * their own words. Code does the checks. A model is consulted only when the plain check is not conclusive, and its answer
 * counts only with a quote that really stands in the person's words.
 *
 * Every condition must hold, or the action still asks: the words are the person's own and in the current request; they ask
 * for that kind of action, not negated; every item acted on is named (or the set it belongs to, when no outside words are in
 * view); nothing is too much (200 items, the whole disk, Library, hidden items, a folder at the top of home, a git project);
 * the result can be undone. A "never" or "ask" rule of the person still wins: that is decided in policy.ts.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { segment } from './context';
import type { Entry } from './types';

export type AskedKind = 'delete' | 'move' | 'install';

export interface AskedFor {
  kind: AskedKind;
  /** What is acted on, each as the person would name it: a file name, an event title, a package name. */
  items: string[];
  /** A folder or a day the items belong to, which the person may name instead of listing them. */
  set?: string;
  /** Other ways the person may say the set, which only a model may connect (for example "the download pile"). */
  aliases?: string[];
  /** Deleted for good: never asked for by words. */
  permanent?: boolean;
  /** Can be taken back: sent to the Trash, a kept copy, or the calendar's own undo. */
  reversible: boolean;
  /** A reason the tool has already found for asking, such as a folder at the top of home. */
  problem?: string;
}

/** Asks a model one question. It answers as JSON: {"asked": true|false, "quote": "the person's exact words"}. */
export type AskJudge = (question: string, facts: { private: boolean }) => Promise<string>;

export type AskedResult = { ok: true; words: string[] } | { ok: false; why: string };

const MAX_ITEMS = 200;
const HOUR = 3_600_000;

const VERBS: Record<AskedKind, RegExp> = {
  delete: /\b(delete|deletes|deleted|remove|removes|removed|trash|erase|clear|discard|cancel|cancels|cancelled|bin|scrap|throw away|get rid of)\b/giu,
  move: /\b(tidy|tidy up|move|moves|sort|organi[sz]e|rename|clean up|file away|put away)\b/giu,
  install: /\b(install|add|set up|download)\b/giu,
};
const NEGATED = /\b(not|no|never|don't|dont|do not|won't|shouldn't|without|stop|cannot|can't)\b/iu;
/** A short reply that points back at the request before it: "yes", "do it", "them". */
const REFERS_BACK = /\b(yes|yep|yeah|ok|okay|do it|go ahead|please do|them|those|these|that one|both|all of them|it)\b/iu;

const no = (why: string): AskedResult => ({ ok: false, why });

/** One spelling for comparing words: apostrophes and quotes straight, spaces single, lower case. */
export function normal(value: string): string {
  return value.replace(/[’‘]/gu, "'").replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim().toLowerCase();
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/**
 * Whether `name` appears in `words` as a whole name. Not as part of a longer one: "budget review" is not named by "budget review (old)",
 * nor "ledger-01" by "ledger-01.txt", and a name followed by a dot and a letter is part of a longer name.
 */
export function namedIn(words: string, name: string): boolean {
  return nameAt(normal(words), name) >= 0;
}

function nameAt(words: string, name: string): number {
  const wanted = normal(name);
  if (!wanted) return -1;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escape(wanted)}(?![\\p{L}\\p{N}_])(?!\\s*[(/:_-]|\\.[\\p{L}\\p{N}])`, 'iu');
  return pattern.exec(words)?.index ?? -1;
}

/** Words that leave something out: what follows them in a sentence is to be kept, whatever the sentence asks for. */
const LEAVES_OUT = /\b(except|excluding|besides|apart from|other than|but not|not the|keep|leave|spare|save for|without touching|don't touch|do not touch)\b/iu;
/** Another thing being asked for: a name after one of these belongs to that, not to the delete before it. */
const OTHER_VERBS = /\b(read|open|show|send|email|mail|summari[sz]e|review|check|write|edit|update|change|fix|copy|back up|share|print|compare|use|make|create|save|find|list|tell|look|reply|answer|book|schedule|remind|merge|translate|call|explain|draft|finish|start|run|convert|export)\b/iu;
/** The words that may stand between "delete" and a name when outside words are in view, so nothing else can be meant. */
const PLAIN_LINK = /^(?:[\s,&"'“”]|\b(?:the|my|our|a|an|this|that|these|those|both|all|of|files?|folders?|events?|meetings?|appointments?|called|named|titled|and|also|please|from|in|on|at|old|packages?|apps?)\b)*$/iu;
/** Asking for a whole set, not for one thing in it: "everything on Friday", "all my Friday meetings". */
const WHOLE_SET = /\b(all|everything|every|each|whole|entire|clear|empty|rest)\b/iu;

const sentencesOf = (words: string): string[] => words.split(/(?<=[.!?;])\s+|\n+/u).map((part) => part.trim()).filter(Boolean);
const negatedBefore = (sentence: string, index: number): boolean => NEGATED.test(sentence.slice(0, index).split(' ').slice(-5).join(' '));

/** True when the words ask for the kind of action, at least once, and that use is not negated in the words before it. */
export function asksFor(words: string, kind: AskedKind): boolean {
  return sentencesOf(normal(words.replace(/\n+/gu, '. '))).some((sentence) => [...sentence.matchAll(VERBS[kind])].some((match) => !negatedBefore(sentence, match.index)));
}

/**
 * Whether the words ask for this kind of action on this very name: the name follows the verb in the same sentence, with nothing
 * between them that keeps it ("delete everything except a.txt") or asks for something else with it ("delete the draft and send a.txt").
 * `names` are the other things acted on, which may stand in between. With `strict`, only plain linking words may. A sentence that
 * keeps the name anywhere wins over one that deletes it.
 */
export function asksForItem(words: string, kind: AskedKind, item: string, options: { names?: readonly string[]; strict?: boolean } = {}): boolean {
  let asked = false;
  for (const sentence of sentencesOf(normal(words.replace(/\n+/gu, '. ')))) {
    const at = nameAt(sentence, item);
    if (at < 0) continue;
    const before = sentence.slice(0, at);
    const verb = [...before.matchAll(VERBS[kind])].at(-1);
    if (LEAVES_OUT.test(before)) return false;
    if (!verb) continue;
    if (negatedBefore(sentence, verb.index)) return false;
    // The other names are taken out first, so a file called "open items.txt" is not read as a verb.
    let between = before.slice(verb.index + verb[0].length);
    for (const name of options.names ?? []) between = between.split(normal(name)).join(' ');
    if (options.strict ? PLAIN_LINK.test(between) : !OTHER_VERBS.test(between)) asked = true;
  }
  return asked;
}

/**
 * The words of the person's current request: their latest message that is not from outside, and the message before it when the
 * latest is a short reply that points back at it, within an hour. Earlier requests (a segment break is a long silence) are not read.
 */
export function requestWords(entries: readonly Entry[]): string | undefined {
  const own = segment(entries).filter((entry) => entry.role === 'you' && !entry.untrusted);
  const last = own.at(-1);
  if (!last) return undefined;
  const earlier = own.at(-2);
  const texts = [last.text];
  if (earlier && last.text.trim().length <= 60 && REFERS_BACK.test(last.text) && last.at - earlier.at <= HOUR) texts.unshift(earlier.text);
  return texts.join('\n');
}

/**
 * The id of the goal a conversation is running: its latest message from the person, which starts the goal. A file made in
 * the goal carries it, so a later delete in the same goal can be told from one made before.
 */
export function goalOf(entries: readonly Entry[]): string | undefined {
  return entries.findLast((entry) => entry.role === 'you' && entry.via === 'goal')?.id;
}

/** Whether a path is more than one yes should take on: the whole disk, the home folder, Library, hidden items, a folder at the top of home, a git project. */
export function pathProblem(file: string, options: { home: string; isDirectory?: boolean; inGitProject?: boolean }): string | undefined {
  const absolute = path.resolve(file);
  const home = path.resolve(options.home);
  if (absolute === path.parse(absolute).root) return 'the whole disk';
  if (absolute === home) return 'your home folder';
  const parts = path.relative(home, absolute).split(path.sep).filter(Boolean);
  if (parts[0] === 'Library' || absolute.startsWith('/Library/')) return 'something in Library';
  if (parts.some((part) => part.startsWith('.'))) return 'a hidden file or folder';
  if (options.isDirectory && parts.length === 1) return 'a folder at the top of your home folder';
  if (options.inGitProject) return 'a project under git';
  return undefined;
}

/** True when a folder at or above the file, below home, holds a git repository: the file is part of a project. */
export function inGitProject(file: string, home: string): boolean {
  const top = path.resolve(home);
  let current = path.dirname(path.resolve(file));
  while (current.startsWith(top + path.sep)) {
    if (existsSync(path.join(current, '.git'))) return true;
    current = path.dirname(current);
  }
  return false;
}

/**
 * Decides whether the person asked for this action, by their own words. Returns the words it relied on, for the audit.
 * `judge` is asked only when the plain check is not conclusive, and only when there are no outside words in view.
 */
export async function checkAsked(asked: AskedFor, entries: readonly Entry[], options: { judge?: AskJudge; now?: number; private?: boolean } = {}): Promise<AskedResult> {
  if (asked.permanent) return no('It deletes for good, which cannot be undone.');
  if (!asked.reversible) return no('It cannot be undone.');
  if (asked.problem) return no(asked.problem);
  if (asked.items.length === 0) return no('Nothing is named to act on.');
  if (asked.items.length > MAX_ITEMS) return no(`More than ${MAX_ITEMS} items.`);
  const spoken = requestWords(entries);
  if (spoken === undefined) return no('There are no words of the person’s for this.');
  const words = normal(spoken.replace(/\n+/gu, '. '));
  if (!asksFor(words, asked.kind)) return no('The person’s words do not ask for this.');
  // Outside words in view: only named items count, and a set is never enough on its own.
  const outside = segment(entries).some((entry) => entry.untrusted === true);
  const unnamed = asked.items.filter((item) => !asksForItem(words, asked.kind, item, { names: asked.set ? [...asked.items, asked.set] : asked.items, strict: outside }));
  if (unnamed.length === 0) return { ok: true, words: asked.items.slice(0, 5) };
  // Something the person said to keep may be among the items, and only they know which: the plan is shown instead.
  if (LEAVES_OUT.test(words)) return no('The words leave something out, so what would go is shown first.');
  // A set stands for its items only when all of it is asked for. "Remove lunch on Friday" says nothing of Friday's other events.
  const setNamed = asked.set !== undefined && asksForItem(words, asked.kind, asked.set) && (asked.kind === 'move' || WHOLE_SET.test(words));
  if (setNamed && !outside) return { ok: true, words: [asked.set!] };
  if (outside || !options.judge || !asked.set || !asked.aliases?.length) return no(`Not named by the person: ${unnamed.slice(0, 3).join(', ')}.`);
  return judgeQuote(asked, words, options.judge, options.private === true);
}

async function judgeQuote(asked: AskedFor, words: string, judge: AskJudge, isPrivate: boolean): Promise<AskedResult> {
  const question = [
    'Answer with JSON only: {"asked": true or false, "quote": "the exact words of the person that show it"}.',
    `Did the person ask to ${asked.kind === 'move' ? 'tidy or move' : 'delete or remove'} the items in “${asked.set}”? Those words may use another name for it.`,
    `The person’s words: ${JSON.stringify(words)}`,
  ].join('\n');
  let answer: { asked?: unknown; quote?: unknown };
  try {
    const raw = await judge(question, { private: isPrivate });
    answer = JSON.parse(/\{[\s\S]*\}/u.exec(raw)?.[0] ?? 'null') ?? {};
  } catch {
    return no('The check could not read the words, so it asks.');
  }
  if (answer.asked !== true || typeof answer.quote !== 'string') return no('The check did not find the person asked for this.');
  const quote = normal(answer.quote);
  // No quote, no pass: the quote must really be in the person's words, and must name the set or one of its other names.
  if (!quote || !words.includes(quote)) return no('The quote is not in the person’s words.');
  if (!asksFor(quote, asked.kind)) return no('The quote does not ask for this.');
  if (![asked.set, ...(asked.aliases ?? [])].some((name) => name && namedIn(quote, name))) return no('The quote does not name what is acted on.');
  return { ok: true, words: [answer.quote] };
}
