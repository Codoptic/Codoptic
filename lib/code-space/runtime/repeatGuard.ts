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
 *
 * A command that hangs moves to a background job, and each job has an id of its own, so neither rule above sees it run again:
 * a four-hour goal started one hanging test, stopped it and started it again 63 times in 92 minutes (1 Jan 2027). That is
 * counted on its own, by command, and the count starts again after any change to the files.
 */
import { createHash } from 'node:crypto';
import { isReadOnlyShellLine } from './shell/policy';
import { commandShape } from './helperProgress';

export const REPEAT_SOFT_THRESHOLD = 3;
export const REPEAT_HARD_THRESHOLD = 5;
export const REPEAT_NEAR_SOFT_THRESHOLD = 5;
export const REPEAT_NEAR_HARD_THRESHOLD = 10;
/** Hard blocks tolerated before the run is ended as stuck. */
export const REPEAT_MAX_BLOCKS = 3;

/** Runs of one hanging command, each stopped by the agent with nothing changed since, before it is warned and before it is refused. */
export const HUNG_WARN_RUNS = 2;
export const HUNG_MAX_RUNS = 3;

export type RepeatVerdict = 'ok' | 'warn' | 'warn-near' | 'warn-hung' | 'block';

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

/** What run_command says when a command moves to the background (terminalTools.ts), with the id of its job. */
const MOVED_TO_JOB = /(?:^|\n)Still running after [^\n]*?moved to background job (job:[\w:-]+)/;

/** The job a command's result says it moved to, or undefined when the command ended. */
export function movedToJob(output: string): string | undefined {
  return MOVED_TO_JOB.exec(output)?.[1];
}

/**
 * The key a command that hangs is counted by: its shape, so "node --test x.js 2>&1 | head -180" after "node --test x.js" is the
 * same attempt. The normal repeat streak keeps the full key, because "| head" and "| tail" of one command are two useful reads.
 */
function hungKeyOf(tool: string, input: unknown): string {
  const given = (input ?? {}) as Record<string, unknown>;
  if (tool !== 'run_command' || typeof given.command !== 'string') return RepeatGuard.keyOf(tool, input);
  return RepeatGuard.keyOf(tool, { ...given, command: commandShape(given.command) });
}

function digest(text: string): string {
  return createHash('sha1').update(text.replace(RUN_TIME, '$1')).digest('hex');
}

/**
 * What a result is compared by. A read's first line carries its numbers (the lines read, the count of the file, the line
 * asked for past the end), which change with every range asked for even when the result is the same dead end (1 Jan 2027:
 * twelve reads past the end of a 432-line file were never the same). Those numbers are set aside; the body is not.
 */
function resultDigest(tool: string, output: string): string {
  if (tool !== 'read_file') return digest(output);
  // Only the read's own wording is set aside: its header, and its past-the-end message. A numbered line of the file is data.
  const masked = output
    .replace(/\(lines \d+-\d+ of \d+\)/, '(lines of #)')
    .replace(/^(.*?)has \d+ lines?, so startLine \d+ is past the end\. Read from line 1 to \d+\./, '$1past the end')
    .replace(/ \(\d+ lines\)\.$/, ' (lines)');
  return digest(masked);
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
  /** The command that last moved to the background: its job, how many runs in a row did, and how many of those were stopped. */
  private hung: { key: string; jobId: string; runs: number; stopped: number } | null = null;
  /** Whether the last block was for a command that hangs each time it runs. */
  blockedHung = false;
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
    const hungBlock = this.hung !== null && this.hung.key === hungKeyOf(tool, input) && this.hung.stopped >= HUNG_MAX_RUNS;
    if (streakBlock || cycleBlock || nearBlock || hungBlock) {
      this.blockedHung = hungBlock;
      this.blockedNear = !hungBlock && !streakBlock && !cycleBlock;
      this.blocks += 1;
      return 'block';
    }
    return 'ok';
  }

  /** After a call ran. `mutated` is true when it changed the workspace successfully. */
  record(tool: string, input: unknown, output: string, mutated: boolean): RepeatVerdict {
    const hungAgain = this.noteHung(tool, input, output, mutated);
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
    if (hungAgain) return 'warn-hung';
    const key = RepeatGuard.keyOf(tool, input);
    // A read counts as the same only when its result is identical: a different part of a file is a different result.
    const id = nearIdOf(tool, input);
    const hash = resultDigest(tool, output);
    const sameNear = this.near !== null && this.near.id === id && (tool === 'read_file' ? resultDigest(tool, this.near.output) === hash : sameButFor(this.near, key, output));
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

  /** Keeps count of a command that hangs, is stopped and is run again. True when this run is the one to warn about. */
  private noteHung(tool: string, input: unknown, output: string, mutated: boolean): boolean {
    const given = (input ?? {}) as Record<string, unknown>;
    if (tool === 'job_kill') {
      if (this.hung && String(given.jobId ?? given.id ?? '') === this.hung.jobId && output.startsWith('Stopping job')) this.hung.stopped += 1;
      return false;
    }
    if (tool !== 'run_command') {
      if (mutated) this.hung = null;
      return false;
    }
    const key = hungKeyOf(tool, input);
    const jobId = movedToJob(output);
    if (!jobId) {
      // It ended this time, or another command may have changed what the hanging one will meet.
      if (this.hung && (this.hung.key === key || !isReadOnlyShellLine(String(given.command ?? '')))) this.hung = null;
      return false;
    }
    // A run that was left to finish is a long command, not a hanging one.
    const again = this.hung !== null && this.hung.key === key && this.hung.stopped === this.hung.runs;
    this.hung = again && this.hung ? { ...this.hung, jobId, runs: this.hung.runs + 1 } : { key, jobId, runs: 1, stopped: 0 };
    return this.hung.runs === HUNG_WARN_RUNS;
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

  /** New work on the same conversation: what was repeated is still refused, but earlier refusals do not end it. */
  startOver(): void {
    this.blocks = 0;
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

const HUNG_ADVICE = 'Something it starts never ends, or it waits for something that never comes. Find the part that hangs: run one test or one file at a time with a short timeoutMs, and look for a server, timer or connection left open, or a promise that never settles. Then change the code or the test before you run this command again. For a server that is meant to keep running, use background: true.';

export function hungRepeatWarning(): string {
  return `\n\n[Loop warning] This command has now hung ${HUNG_WARN_RUNS} times with no change to the files in between, so it will hang again. ${HUNG_ADVICE}`;
}

export function hungBlockedMessage(): string {
  return `Not run: this command hung ${HUNG_MAX_RUNS} times and was stopped each time, and no file has changed since. ${HUNG_ADVICE}`;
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
