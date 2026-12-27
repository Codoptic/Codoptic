/**
 * Repeated-call guard for the agentic loop (the Cline loop-detection pattern: warn at three
 * identical calls, stop at five).
 *
 * A call is "identical" when the tool name, its input and, after it ran, its output all match the
 * previous call. Checking the output means polling a build or re-running a test that now behaves
 * differently never counts, and a successful edit resets the streak, so the normal edit -> test ->
 * edit -> test cycle cannot trip it. A command does not reset it, though it may change files: one
 * script ran 90 times over, each run counted as a change (28 Dec 2026).
 */
import { createHash } from 'node:crypto';

export const REPEAT_SOFT_THRESHOLD = 3;
export const REPEAT_HARD_THRESHOLD = 5;
/** Hard blocks tolerated before the run is ended as stuck. */
export const REPEAT_MAX_BLOCKS = 3;

export type RepeatVerdict = 'ok' | 'warn' | 'block';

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

function digest(text: string): string {
  return createHash('sha1').update(text.replace(RUN_TIME, '$1')).digest('hex');
}

export class RepeatGuard {
  private lastKey: string | null = null;
  private lastOutput: string | null = null;
  private streak = 0;
  private blocks = 0;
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
    if (streakBlock || cycleBlock) {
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
      return 'ok';
    }
    const key = RepeatGuard.keyOf(tool, input);
    const hash = digest(output);
    if (key === this.lastKey && hash === this.lastOutput) this.streak += 1;
    else {
      this.lastKey = key;
      this.lastOutput = hash;
      this.streak = 1;
    }
    this.history.push({ key, hash });
    if (this.history.length > HISTORY_CAP) this.history.shift();
    const cycles = Math.max(...CYCLE_PERIODS.map((period) => this.cycleReps(period)));
    return this.streak === REPEAT_SOFT_THRESHOLD || cycles === REPEAT_SOFT_THRESHOLD ? 'warn' : 'ok';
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

export function repeatBlockedMessage(tool: string): string {
  return `Not run: ${tool} was called with identical input ${REPEAT_HARD_THRESHOLD - 1} times in a row with the same result. Do something different (read another file, change the code, or finish with attempt_completion success=false and the exact blocker).`;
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
