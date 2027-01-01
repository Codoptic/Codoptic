import { createHash } from 'node:crypto';

/**
 * Progress for a helper's loop. A helper that keeps calling tools while its files and its reads stop changing is going
 * round in place (a runaway journal or a repeated check). It is told once to finish with what it has; if it still makes
 * no progress it is ended, with the reason. Reading a new file, or changing one, is progress.
 */

/** Turns with nothing new before the helper is told once to finish. */
export const IDLE_TELL_TURNS = 6;
/** Turns after that telling, still with nothing new, before the helper is ended. */
export const IDLE_END_TURNS = 6;
/** With the clock passed in: a helper with nothing new for this long (and two idle turns) is told to finish. */
export const NO_PROGRESS_TELL_MS = 150_000;
/** With the clock passed in: a helper told to finish that has had nothing new for this long is ended, however few turns it took. */
export const NO_PROGRESS_END_MS = 300_000;

export interface ProgressInput {
  ledger: ReadonlyMap<string, { afterContent: string; deleted: boolean }>;
  readCount: number;
}

/** A read's identity: the file and the part of it asked for. Reading another part of a file is a new read. */
export function readKey(input: unknown): string {
  const args = (input ?? {}) as Record<string, unknown>;
  const part = (...keys: string[]) => keys.map((key) => String(args[key] ?? '')).join(':');
  return `${String(args.path ?? '').trim()}|${part('startLine', 'offset')}|${part('endLine', 'limit')}`;
}

const sha1 = (text: string): string => createHash('sha1').update(text).digest('hex');

/** What the helper has changed and read so far. The same fingerprint means nothing new happened. */
export function progressFingerprint(input: ProgressInput): string {
  const files = [...input.ledger.entries()]
    .map(([path, entry]) => `${path}\u0000${entry.deleted ? 'deleted' : sha1(entry.afterContent)}`)
    .sort();
  return sha1(`${files.join('\n')}|reads:${input.readCount}`);
}

/** One tool call's result, as the loop saw it this turn. */
export interface ToolOutcome {
  name: string;
  input: unknown;
  output: string;
  isError?: boolean;
}

/** Journal bookkeeping counts only when it says something new: a journal rewritten with the same facts makes no progress. */
const BOOKKEEPING = new Set<string>();
/** Calls that wait on something other than the model: a background command, an approval. Their turns are not idle. */
const WAITING = new Set(['job_output', 'wait_for']);

/** A result with the times, durations, temporary paths and process ids removed, so the same answer compares equal. */
export function normalizeOutput(output: string): string {
  return output
    .replace(/\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?/g, '<time>')
    .replace(/\b\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\b/g, '<time>')
    .replace(/\b\d+(\.\d+)?\s?(ms|s|sec|secs|seconds|m|min|minutes)\b/g, '<duration>')
    .replace(/(\/private)?\/(tmp|var\/folders)\/[^\s'\"),]+/g, '<tmp>')
    .replace(/\bpid[:= ]\d+/gi, 'pid <n>');
}

/**
 * A command with what does not change its result set aside: a pipe to head, tail, tee, less, more or wc, the stderr
 * redirect, reporter flags and spacing. "node --test x.js 2>&1 | head -180" and "node --test x.js" are one attempt.
 * Numbers are kept, so two test files named t1 and t2 stay two commands.
 */
export function commandShape(command: string): string {
  return command
    .replace(/\s*\|\s*(?:head|tail|tee|less|more|wc)\b[^|;&\n]*/g, '')
    .replace(/\s*2>&1/g, '')
    .replace(/\s--?(?:test-)?reporter(?:=|\s+)\S+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The input as the result compares it: a command by its shape, without the time it was allowed to run. */
function comparedInput(name: string, input: unknown): unknown {
  if (!input || typeof input !== 'object') return input ?? null;
  const { timeoutMs: _timeoutMs, ...rest } = input as Record<string, unknown>;
  if (name === 'run_command' && typeof rest.command === 'string') return { ...rest, command: commandShape(rest.command) };
  return rest;
}

/** A result's identity: the tool, its input as compared, and its normalised output. */
export function outcomeKey(outcome: ToolOutcome): string {
  return sha1(`${outcome.name}\u0000${JSON.stringify(comparedInput(outcome.name, outcome.input))}\u0000${normalizeOutput(outcome.output)}`);
}

export interface ProgressTracker {
  last?: string;
  idle: number;
  told: boolean;
  /** Every useful result this helper has had, by identity. A result it has not had before is progress. */
  seen: Set<string>;
  /** Every state of its files and reads it has been in. Going back to one of them is not progress. */
  states: Set<string>;
  /** When it last made progress, on the clock the caller passes in. */
  progressAt?: number;
}

export function newProgressTracker(): ProgressTracker {
  return { idle: 0, told: false, seen: new Set(), states: new Set() };
}

export type ProgressVerdict = 'progress' | 'idle' | 'tell' | 'end' | 'waiting';

/**
 * One turn's verdict. `now` is optional: without it only the turn counts apply, as before. With it, a helper with nothing new
 * for NO_PROGRESS_END_MS after being told is ended, and a helper with nothing new for NO_PROGRESS_TELL_MS is told. Progress
 * always restarts both clocks, so the clock never ends a helper that is moving.
 */
export function observeProgress(tracker: ProgressTracker, fingerprint: string, outcomes: ToolOutcome[] = [], now?: number): ProgressVerdict {
  // A command still running or a wait for approval is not the helper going round in place.
  if (outcomes.some((outcome) => WAITING.has(outcome.name) && !outcome.isError)) return 'waiting';
  let newResult = false;
  for (const outcome of outcomes) {
    if (outcome.isError || BOOKKEEPING.has(outcome.name)) continue;
    const key = outcomeKey(outcome);
    if (!tracker.seen.has(key)) newResult = true;
    tracker.seen.add(key);
  }
  const newState = !tracker.states.has(fingerprint);
  tracker.states.add(fingerprint);
  if (newState || newResult) {
    tracker.last = fingerprint;
    tracker.idle = 0;
    tracker.told = false;
    tracker.progressAt = now;
    return 'progress';
  }
  tracker.idle += 1;
  if (tracker.progressAt === undefined) tracker.progressAt = now;
  const quietFor = now !== undefined && tracker.progressAt !== undefined ? now - tracker.progressAt : 0;
  if (!tracker.told && (tracker.idle >= IDLE_TELL_TURNS || (tracker.idle >= 2 && quietFor >= NO_PROGRESS_TELL_MS))) {
    tracker.told = true;
    return 'tell';
  }
  if (tracker.told && (tracker.idle >= IDLE_TELL_TURNS + IDLE_END_TURNS || quietFor >= NO_PROGRESS_END_MS)) return 'end';
  return 'idle';
}
