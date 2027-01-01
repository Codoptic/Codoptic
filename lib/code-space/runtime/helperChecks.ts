/**
 * The checks a helper really ran, read from its own command results. The footer the main agent reads says which checks ran and how
 * each last went. Recognised check programs (checkCommands.ts) count, and so does a script run with an interpreter (`node check.js`)
 * when its output reports a test result.
 */
import { isRecognisedCheckCommand, ranNoTests, testsFailedInOutput } from './checkCommands';
import { checksIn } from './commandProof';
import { isNonCode } from './validationBaseline';
import type { LedgerEntry } from './tools/context';

/**
 * passed, failed and ran no tests are results of a run. not_run: the command never started (refused, or skipped by policy).
 * unfinished: it is still running in the background, or was cut off by its time limit, so it neither passed nor failed here.
 * other_helper: it failed only in files another live helper is writing in this folder, so it is not this helper's failure.
 */
export type HelperCheckStatus = 'passed' | 'failed' | 'no_tests' | 'unfinished' | 'not_run' | 'other_helper';

export interface HelperCheckLine {
  command: string;
  status: HelperCheckStatus;
}

export interface HelperCheckReport {
  /** Each check with its last status, in the order first run. */
  checks: HelperCheckLine[];
  /** The status of the check that ran last in time. */
  lastRan?: HelperCheckStatus;
  /** Code files changed since the last check ran (prose and images do not count). */
  changedAfterCheck: string[];
}

const INTERPRETERS = new Set(['node', 'python', 'python3', 'bash', 'sh', 'zsh', 'ruby', 'tsx', 'ts-node', 'deno', 'bun']);
const SCRIPT_FILE = /\.(?:m?js|cjs|ts|py|sh|rb)$/i;
/** How a result starts when the command never ran: refused by policy, or skipped. */
const NOT_RUN = /^(?:Command refused|Not run\b)/;
/** How a result starts when the command was cut off by its time limit. */
const TIMED_OUT = /^Timed out after/;

/** A script run by an interpreter, or run by its own path: `node check.js`, `python3 scripts/check.py`, `./check.sh`. */
function isScriptRun(command: string): boolean {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  const program = (tokens[0] ?? '').replace(/^.*\//, '');
  if (!program) return false;
  if (INTERPRETERS.has(program)) {
    const script = tokens.slice(1).find((token) => !token.startsWith('-'));
    return Boolean(script && SCRIPT_FILE.test(script));
  }
  return SCRIPT_FILE.test(tokens[0] ?? '') || (tokens[0] ?? '').startsWith('./');
}

/** Output that reports a test result: a count of passed tests, a TAP pass count, or a line saying all passed. */
function reportsPassing(output: string): boolean {
  return /\b\d+\s+(?:tests?\s+)?(?:passed|passing)\b/i.test(output) || /^(?:#|ℹ)\s*pass\s+[1-9]/im.test(output) || /\ball tests (?:passed|pass)\b/i.test(output);
}

/**
 * How one command run went, or undefined when it was not a check. `errored` is the run's own error flag (a non-zero exit, or a
 * refused command). A run that exits 0 but whose output reports failing tests is a failure (`npm test | tail` exits 0).
 */
export function checkStatusOf(command: string, output: string, errored: boolean): HelperCheckStatus | undefined {
  const recognised = isRecognisedCheckCommand(command);
  // A check among other commands (`rm -f out.json && npm test; echo "EXIT: $?"`): its own exit code counts, not the line's.
  const inside = recognised || NOT_RUN.test(output) || TIMED_OUT.test(output) || /moved to background job/.test(output) ? [] : checksIn({ line: command, exitCode: errored ? 1 : 0, output });
  if (inside.length) {
    if (inside.some((check) => check.exitCode)) return 'failed';
    if (ranNoTests(output)) return 'no_tests';
    return inside.every((check) => check.exitCode === 0) || reportsPassing(output) ? 'passed' : undefined;
  }
  const scriptCheck = !recognised && isScriptRun(command) && (testsFailedInOutput(output) || reportsPassing(output));
  if (!recognised && !scriptCheck) return undefined;
  if (NOT_RUN.test(output)) return 'not_run';
  if (TIMED_OUT.test(output) || /moved to background job/.test(output)) return 'unfinished';
  if (errored || testsFailedInOutput(output)) return 'failed';
  if (ranNoTests(output)) return 'no_tests';
  return 'passed';
}

/**
 * The checks one helper ran during one attempt. Each command keeps only its last result, so a check that failed and then passed
 * counts as passed. The check that ran last in time decides whether the helper's own success claim is backed up. `ledger` is the
 * attempt's changed-file ledger, read to say which code changed after the last check.
 */
export class HelperChecks {
  /** Results not yet matched to their command event, by the tool call's id. */
  private readonly pending = new Map<string, { output: string; errored: boolean }>();
  private readonly last = new Map<string, HelperCheckStatus>();
  private lastRan: HelperCheckStatus | undefined;
  /** Each file's content when the last check ran. */
  private snapshot: Map<string, string> | undefined;

  /** `elsewhere` says a failing result is only in files another live helper holds, so it is not this helper's failure. */
  constructor(private readonly ledger: Map<string, LedgerEntry> = new Map(), private readonly elsewhere: (output: string) => boolean = () => false) {}

  /** The result the loop emits for a tool call, with its id. Matched to its command event by that id, not by order. */
  noteResult(output: string | undefined, errored: boolean, toolCallId?: string): void {
    if (toolCallId) this.pending.set(toolCallId, { output: output ?? '', errored });
  }

  /** The command event that ends a tool call (`tool.completed` or `tool.failed`), with the command it ran. */
  noteCommand(type: string, payload: unknown): void {
    if (type !== 'tool.completed' && type !== 'tool.failed') return;
    const data = (payload ?? {}) as { command?: unknown; toolCallId?: unknown };
    const id = typeof data.toolCallId === 'string' ? data.toolCallId : undefined;
    const pending = id ? this.pending.get(id) : undefined;
    if (id) this.pending.delete(id);
    if (typeof data.command !== 'string' || !data.command.trim() || !pending) return;
    const command = data.command.trim();
    // Not `recoverable`: a command's result carries it whether it passed or not. The result's own error flag says which.
    const errored = pending.errored || type === 'tool.failed';
    const found = checkStatusOf(command, pending.output, errored);
    if (!found) return;
    const status: HelperCheckStatus = found === 'failed' && this.elsewhere(pending.output) ? 'other_helper' : found;
    // A command that never started does not replace a result already recorded for it.
    if (status === 'not_run') {
      if (!this.last.has(command)) this.last.set(command, status);
      return;
    }
    this.last.set(command, status);
    this.lastRan = status;
    this.snapshot = new Map(Array.from(this.ledger, ([file, entry]) => [file, entry.afterContent]));
  }

  /** Each check with its last status, in the order first run. */
  lines(): HelperCheckLine[] {
    return [...this.last.entries()].map(([command, status]) => ({ command, status }));
  }

  report(): HelperCheckReport {
    return { checks: this.lines(), lastRan: this.lastRan, changedAfterCheck: this.changedAfterLastCheck() };
  }

  private changedAfterLastCheck(): string[] {
    if (!this.snapshot) return [];
    const snapshot = this.snapshot;
    return Array.from(this.ledger, ([file, entry]) => ({ file, changed: snapshot.get(file) !== entry.afterContent }))
      .filter(({ file, changed }) => changed && !isNonCode(file))
      .map(({ file }) => file);
  }
}
