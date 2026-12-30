/**
 * Repeated-call guard for the agentic loop (the Cline loop-detection pattern: warn at three
 * identical calls, stop at five).
 *
 * A call is "identical" when the tool name, its input and, after it ran, its output all match the
 * previous call. Checking the output means polling a build or re-running a test that now behaves
 * differently never counts, and a successful edit resets the streak, so the normal edit -> test ->
 * edit -> test cycle cannot trip it. A command does not reset it, though it may change files: one
 * script ran 90 times over, each run counted as a change (28 Dec 2026).
 *
 * A command that differs from the last only in its numbers, and gives the same output once those numbers are set
 * aside, is the same command: one model wrote and ran regex1.js, regex2.js and on to regex404.js until its time ran
 * out (28 Dec 2026). These are less certain than an exact repeat, so they are allowed twice as often.
 */
import { createHash } from 'node:crypto';

export const REPEAT_SOFT_THRESHOLD = 3;
export const REPEAT_HARD_THRESHOLD = 5;
export const REPEAT_NEAR_SOFT_THRESHOLD = 5;
export const REPEAT_NEAR_HARD_THRESHOLD = 10;
/** Hard blocks tolerated before the run is ended as stuck. */
export const REPEAT_MAX_BLOCKS = 3;

export type RepeatVerdict = 'ok' | 'warn' | 'warn-near' | 'block';

/** Cycle lengths checked for alternating calls: A,B,A,B (2) and A,B,C,A,B,C (3). */
const CYCLE_PERIODS = [2, 3];
const HISTORY_CAP = 16;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, v]) => `${JSON.stringify(key)}:${stableStringify(v)}`).join(',')}}`;
}

/** A command's first line carries how long it took, which differs between two runs that did the same. */
const RUN_TIME = /^([^\n]*?) · \d+(?:\.\d+)?(?:ms|s)(?= · |\n|$)/;

/** Tools whose calls can repeat with only numbers or spelling changed (see nearIdOf). */
const NEAR_TOOLS = new Set(['run_command', 'read_file']);
/** Arguments that choose which part of a file is read: a read of another part is a different call, and its result says so. */
const READ_RANGE_KEYS = new Set(['offset', 'limit', 'startLine', 'endLine', 'start_line', 'end_line', 'line']);

/**
 * What makes two calls the same for the near-repeat check. A command is compared by its shape (its numbers set aside). A read
 * is compared by its file: the range is left out and the path spelled one way ("./a.ts", "a.ts " and "a.ts" are one file).
 */
function nearIdOf(tool: string, input: unknown): string {
  if (tool !== 'read_file') return shapeOf(RepeatGuard.keyOf(tool, input));
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries((withoutFreeText(input) ?? {}) as Record<string, unknown>)) {
    if (!READ_RANGE_KEYS.has(key)) rest[key] = value;
  }
  if (typeof rest.path === 'string') rest.path = rest.path.trim().replace(/^(\.\/)+/, '').replace(/\/{2,}/g, '/');
  return `read_file:${stableStringify(rest)}`;
}

function digest(text: string): string {
  return createHash('sha1').update(text.replace(RUN_TIME, '$1')).digest('hex');
}

const NUMBER = /\d+/g;

/** A call with its numbers taken out: two calls of one shape differ only in numbers. */
function shapeOf(key: string): string {
  return key.replace(NUMBER, '#');
}

/** Whether two outputs match once the numbers by which the two calls differ are set aside. */
function sameButFor(before: { key: string; output: string }, key: string, output: string): boolean {
  const was = before.key.match(NUMBER) ?? [];
  const now = key.match(NUMBER) ?? [];
  const differing = new Set(was.flatMap((value, index) => (value === now[index] ? [] : [value, now[index] ?? ''])));
  const mask = (text: string) => text.replace(RUN_TIME, '$1').replace(NUMBER, (value) => (differing.has(value) ? '#' : value));
  return mask(before.output) === mask(output);
}

export class RepeatGuard {
  private lastKey: string | null = null;
  private lastOutput: string | null = null;
  private streak = 0;
  private blocks = 0;
  /** The last command, and how many in a row have matched it apart from their numbers. */
  private near: { id: string; key: string; output: string } | null = null;
  private nearStreak = 0;
  /** Whether the last block was for commands that only differ in their numbers. */
  blockedNear = false;
  /** Recent (call, output) pairs since the last successful change, for alternating loops with unchanged output. */
  private history: Array<{ key: string; hash: string }> = [];

  static keyOf(tool: string, input: unknown): string {
    return `${tool}:${stableStringify(withoutFreeText(input))}`;
  }

  /** Before running a call: block it when it would be the fifth identical call with identical output. */
  check(tool: string, input: unknown): RepeatVerdict {
    const key = RepeatGuard.keyOf(tool, input);
    const streakBlock = this.lastKey === key && this.streak >= REPEAT_HARD_THRESHOLD - 1;
    // The call would be the next one of a cycle that has already repeated the hard threshold times.
    const cycleBlock = CYCLE_PERIODS.some((period) => this.history.length >= period && this.history[this.history.length - period]?.key === key && this.cycleReps(period) >= REPEAT_HARD_THRESHOLD);
    const nearBlock = this.near !== null && this.nearStreak >= REPEAT_NEAR_HARD_THRESHOLD - 1 && this.near.id === nearIdOf(tool, input);
    if (streakBlock || cycleBlock || nearBlock) {
      this.blockedNear = !streakBlock && !cycleBlock;
      this.blocks += 1;
      return 'block';
    }
    return 'ok';
  }

  /** After a call ran. `mutated` is true when it changed the workspace successfully. */
  record(tool: string, input: unknown, output: string, mutated: boolean): RepeatVerdict {
    // A command counts as a change whether or not it changed anything, so only what it gives says whether it did.
    if (mutated && tool !== 'run_command') {
      this.lastKey = null;
      this.lastOutput = null;
      this.streak = 0;
      this.history = [];
      this.near = null;
      this.nearStreak = 0;
      return 'ok';
    }
    const key = RepeatGuard.keyOf(tool, input);
    // A read counts as the same only when its result is identical: a different part of a file is a different result.
    const id = nearIdOf(tool, input);
    const hash = digest(output);
    const sameNear = this.near !== null && this.near.id === id && (tool === 'read_file' ? digest(this.near.output) === hash : sameButFor(this.near, key, output));
    this.nearStreak = NEAR_TOOLS.has(tool) && sameNear ? this.nearStreak + 1 : 1;
    this.near = NEAR_TOOLS.has(tool) ? { id, key, output } : null;
    if (key === this.lastKey && hash === this.lastOutput) this.streak += 1;
    else {
      this.lastKey = key;
      this.lastOutput = hash;
      this.streak = 1;
    }
    this.history.push({ key, hash });
    if (this.history.length > HISTORY_CAP) this.history.shift();
    const cycles = Math.max(...CYCLE_PERIODS.map((period) => this.cycleReps(period)));
    if (this.streak === REPEAT_SOFT_THRESHOLD || cycles === REPEAT_SOFT_THRESHOLD) return 'warn';
    // Only when the calls differ: an exact repeat has its own warning, sooner.
    return this.nearStreak === REPEAT_NEAR_SOFT_THRESHOLD && this.streak < REPEAT_SOFT_THRESHOLD ? 'warn-near' : 'ok';
  }

  /**
   * Full repetitions of the trailing cycle of `period` distinct calls, where each call returned the same output as
   * the last time it ran. A single repeated call is a streak, not a cycle, and is counted above.
   */
  private cycleReps(period: number): number {
    const history = this.history;
    const n = history.length;
    if (n < 2 * period) return 0;
    if (new Set(history.slice(n - period).map((entry) => entry.key)).size !== period) return 0;
    let matches = 0;
    for (let index = n - 1; index - period >= 0; index -= 1) {
      const entry = history[index];
      const earlier = history[index - period];
      if (!entry || !earlier || entry.key !== earlier.key || entry.hash !== earlier.hash) break;
      matches += 1;
    }
    return Math.floor((matches + period) / period);
  }

  get stuck(): boolean {
    return this.blocks >= REPEAT_MAX_BLOCKS;
  }

  get repeats(): number {
    return this.streak;
  }
}

export function repeatWarning(tool: string, count: number): string {
  return `\n\n[Loop warning] You have now called ${tool} with identical input ${count} times in a row and got the same result. Repeating it will not change the outcome. Change approach: read different files, edit something, or report the blocker with attempt_completion success=false.`;
}

export function nearRepeatWarning(): string {
  return `\n\n[Loop warning] The last ${REPEAT_NEAR_SOFT_THRESHOLD} commands differ only in their numbers and gave the same result. Running another copy will not change it. Use what this result already tells you: write the code, or try something different.`;
}

export function repeatBlockedMessage(tool: string, near = false): string {
  const what = near
    ? `the last ${REPEAT_NEAR_HARD_THRESHOLD - 1} commands differ only in their numbers and gave the same result`
    : `${tool} was called with identical input ${REPEAT_HARD_THRESHOLD - 1} times in a row with the same result`;
  return `Not run: ${what}. Do something different (read another file, change the code, or finish with attempt_completion success=false and the exact blocker).`;
}

/** Prose the model writes to justify a call. Rewording it does not change what the call does (audit TL-4). */
const FREE_TEXT_KEYS = new Set(['reason', 'explanation', 'rationale', 'description', 'summary', 'thought']);

/** The input with free-text justification fields removed at every depth, so a no-op rewording is still a repeat. */
export function withoutFreeText(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutFreeText);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (!FREE_TEXT_KEYS.has(key)) out[key] = withoutFreeText(entry);
    }
    return out;
  }
  return value;
}
