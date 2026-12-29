import { bringEssentials } from './sessionCopy';
import { checkCacheKey, lookupCheck, storeCheck, type ChangeLedger } from './checkCache';
import { formatCommand, isRiskyTerminalCommand, redactTerminalOutput, type TerminalCommand } from './terminalPolicy';
import { TerminalRunner, stripAnsi } from './terminalRunner';
import { sameFailureAsBaseline } from './validationBaseline';
import { syntaxCheckChangedFiles, ValidationRunner, type ValidationRunResult } from './validationRunner';

/**
 * The project's own checks, run in a copy before it is merged. Only the commands the project already has are run (its package
 * scripts for test, lint, typecheck and build). A command that the run's approval rules would not let run unasked is not run:
 * the outcome says which one needs the person's OK, and it runs only after they name it. A failure that already fails the same way
 * on the target branch does not hold the copy.
 */

/** Time a single check may take before it is stopped. */
export const CHECK_LIMIT_MS = 5 * 60 * 1000;
const TAIL_LINES = 20;
const CHECK_KINDS = new Set(['test', 'lint', 'typecheck', 'build', 'e2e']);

export interface CheckContext {
  /** The project folder: where the same check is run on the target branch to tell an old failure from a new one. */
  root: string;
  /** Commands the person has said yes to, by their shown text. */
  approved: string[];
  signal?: AbortSignal;
  /** Called as each command starts, so the screen can show it. */
  onStart?: (command: string) => void;
  /** Test seam: a command list instead of the project's own. */
  commands?: TerminalCommand[];
}

export type CheckOutcome =
  | { status: 'passed'; ran: string[]; cached: string[]; note: string }
  | { status: 'none'; note: string }
  | { status: 'failed'; command: string; lines: string[]; note: string }
  | { status: 'preexisting'; command: string; note: string }
  | { status: 'needs_approval'; command: string }
  | { status: 'stopped'; command: string }
  | { status: 'timed_out'; command: string };

/** The run-scoped cache of passed checks, keyed by the copy's commit: a check that passed on the same commit is not run again. */
const ledgers = new Map<string, ChangeLedger>();

export async function runProjectChecks(dir: string, changed: string[], ctx: CheckContext, tipSha: string): Promise<CheckOutcome> {
  // A copy made before the project's node_modules was linked gets the same links a new copy gets, so its checks can run.
  bringEssentials(ctx.root, dir);
  const detected = ctx.commands ?? (await new ValidationRunner().detectValidationCommands(dir, changed)).filter((command) => CHECK_KINDS.has(command.kind));
  const syntax = await syntaxCheckChangedFiles(dir, `queue-${Date.now()}`, changed);
  if (syntax && syntax.status === 'failed') {
    return { status: 'failed', command: 'syntax check (changed files)', lines: tailOf(syntax.output), note: 'A changed file does not parse.' };
  }
  if (!detected.length) return { status: 'none', note: 'No checks found; only syntax was checked' };
  const ran: string[] = [];
  const cached: string[] = [];
  const ledgerKey = `${dir}@${tipSha}`;
  const ledger = ledgers.get(ledgerKey) ?? new Map();
  ledgers.set(ledgerKey, ledger);
  for (const command of detected) {
    const shown = formatCommand(command);
    const approved = ctx.approved.includes(shown);
    if (isRiskyTerminalCommand(command) && !approved) return { status: 'needs_approval', command: shown };
    const key = checkCacheKey(shown, dir, tipSha);
    if (lookupCheck(ledger, key)) {
      cached.push(shown);
      continue;
    }
    if (ctx.signal?.aborted) return { status: 'stopped', command: shown };
    ctx.onStart?.(shown);
    const result = await new TerminalRunner().run({ ...command, timeoutMs: CHECK_LIMIT_MS }, dir, ctx.signal, { allowRisky: approved });
    if (ctx.signal?.aborted) return { status: 'stopped', command: shown };
    if (result.timedOut) return { status: 'timed_out', command: shown };
    if (result.status === 'passed') {
      storeCheck(ledger, key, { command: shown, status: result.status, output: result.output, exitCode: result.exitCode, durationMs: result.durationMs }, '');
      ran.push(shown);
      continue;
    }
    // Did the target branch already fail the same way? Then the copy did not cause it, and it does not hold the copy.
    // The project folder itself is the target: there is no other branch to compare with.
    const run = asValidation(command, result);
    const baseline = ctx.root === dir ? null : await new TerminalRunner().run({ ...command, timeoutMs: CHECK_LIMIT_MS }, ctx.root, ctx.signal, { allowRisky: approved }).catch(() => null);
    if (baseline && baseline.status !== 'passed' && sameFailureAsBaseline(run, asValidation(command, baseline))) {
      return { status: 'preexisting', command: shown, note: `${shown} already fails the same way on the target branch, so it does not hold this copy.` };
    }
    return { status: 'failed', command: shown, lines: tailOf(result.output), note: `${shown} fails in the copy.` };
  }
  return { status: 'passed', ran, cached, note: ran.length || cached.length ? `Checks pass: ${[...ran, ...cached].join(', ')}.` : 'No checks ran.' };
}

function asValidation(command: TerminalCommand, result: { status: string; output: string; durationMs: number }): ValidationRunResult {
  return { ...result, status: result.status as ValidationRunResult['status'], command: formatCommand(command), kind: command.kind } as ValidationRunResult;
}

/** The last lines of a failure, with secrets redacted and colour codes removed: enough to see what broke. */
export function tailOf(output: string): string[] {
  return redactTerminalOutput(stripAnsi(output)).split('\n').filter((line) => line.trim()).slice(-TAIL_LINES);
}
