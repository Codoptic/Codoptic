/**
 * Repeated-call guard for the agentic loop (the Cline loop-detection pattern: warn at three
 * identical calls, stop at five).
 *
 * A call is "identical" when the tool name, its input and, after it ran, its output all match the
 * previous call. Checking the output means polling a build or re-running a test that now behaves
 * differently never counts, and any successful change to the workspace resets the streak, so the
 * normal edit -> test -> edit -> test cycle cannot trip it.
 */
import { createHash } from 'node:crypto';

export const REPEAT_SOFT_THRESHOLD = 3;
export const REPEAT_HARD_THRESHOLD = 5;
/** Hard blocks tolerated before the run is ended as stuck. */
export const REPEAT_MAX_BLOCKS = 3;

export type RepeatVerdict = 'ok' | 'warn' | 'block';

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, v]) => `${JSON.stringify(key)}:${stableStringify(v)}`).join(',')}}`;
}

function digest(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

export class RepeatGuard {
  private lastKey: string | null = null;
  private lastOutput: string | null = null;
  private streak = 0;
  private blocks = 0;

  static keyOf(tool: string, input: unknown): string {
    return `${tool}:${stableStringify(withoutFreeText(input))}`;
  }

  /** Before running a call: block it when it would be the fifth identical call with identical output. */
  check(tool: string, input: unknown): RepeatVerdict {
    if (this.lastKey !== RepeatGuard.keyOf(tool, input)) return 'ok';
    if (this.streak >= REPEAT_HARD_THRESHOLD - 1) {
      this.blocks += 1;
      return 'block';
    }
    return 'ok';
  }

  /** After a call ran. `mutated` is true when it changed the workspace successfully. */
  record(tool: string, input: unknown, output: string, mutated: boolean): RepeatVerdict {
    if (mutated) {
      this.lastKey = null;
      this.lastOutput = null;
      this.streak = 0;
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
    return this.streak === REPEAT_SOFT_THRESHOLD ? 'warn' : 'ok';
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
