import { createHash } from 'node:crypto';
import { CHECK_LIMIT_MS, scriptBodyOf, tailOf } from '../copyChecks';
import { bringEssentials } from '../sessionCopy';
import { formatCommand, isRiskyScriptText, isRiskyTerminalCommand, type TerminalCommand } from '../terminalPolicy';
import { TerminalRunner, type TerminalRunResult } from '../terminalRunner';

/**
 * A step's `check: command:` (and a workflow's final check). The command runs in the step's own copy, through the same runner,
 * time limit, risk rules and approvals the project's own checks use. It is one program with plain arguments: no chaining, pipes
 * or redirects, so what is run is what is shown. A command that exits 0 but finds no tests is not a pass.
 */

export type CommandCheckOutcome =
  | { status: 'passed'; command: string }
  | { status: 'failed'; command: string; lines: string[]; reason?: string }
  | { status: 'needs_approval'; command: string; key: string }
  | { status: 'stopped'; command: string }
  | { status: 'timed_out'; command: string };

export type CommandRun = (command: TerminalCommand, dir: string, signal: AbortSignal | undefined, allowRisky: boolean) => Promise<Pick<TerminalRunResult, 'status' | 'output' | 'timedOut'>>;

export interface CommandCheckInput {
  /** The project folder: its node_modules and other linked essentials are brought into the copy, as for the project's own checks. */
  root: string;
  /** The copy the command runs in. */
  dir: string;
  command: string;
  /** Approved commands, by the text shown for them (with the script's hash for a package script). */
  approved: string[];
  signal?: AbortSignal;
}

export interface CommandCheckDeps {
  run: CommandRun;
  bring: (root: string, dir: string) => void;
}

const NO_TESTS = /\bno tests? (?:were |was )?found\b|\bno test files found\b|\bno tests ran\b|^#\s*tests\s+0\b/im;
const SHELL_WORDS = /[&|;<>`$()]/;

/** The one program a command check runs, or null when the text is not a plain command. */
export function commandOf(text: string): TerminalCommand | null {
  const trimmed = text.trim();
  if (!trimmed || SHELL_WORDS.test(trimmed)) return null;
  const [program, ...args] = trimmed.split(/\s+/);
  if (!program) return null;
  return { kind: 'test', command: program, args, reason: 'a workflow step check' };
}

export const defaultCommandCheckDeps: CommandCheckDeps = {
  run: (command, dir, signal, allowRisky) => new TerminalRunner().run({ ...command, timeoutMs: CHECK_LIMIT_MS }, dir, signal, { allowRisky }),
  bring: (root, dir) => {
    bringEssentials(root, dir);
  },
};

export async function runCommandCheck(input: CommandCheckInput, given: Partial<CommandCheckDeps> = {}): Promise<CommandCheckOutcome> {
  const deps = { ...defaultCommandCheckDeps, ...given };
  const command = commandOf(input.command);
  if (!command) return { status: 'failed', command: input.command.trim(), lines: [], reason: 'not a plain command' };
  const shown = formatCommand(command);
  const body = scriptBodyOf(command, input.dir);
  const key = body ? `${shown} #${createHash('sha256').update(body).digest('hex').slice(0, 12)}` : shown;
  const approved = input.approved.includes(key);
  const risky = isRiskyTerminalCommand(command) || (body !== null && isRiskyScriptText(body));
  if (risky && !approved) return { status: 'needs_approval', command: shown, key };
  if (input.signal?.aborted) return { status: 'stopped', command: shown };
  deps.bring(input.root, input.dir);
  const result = await deps.run(command, input.dir, input.signal, approved);
  if (input.signal?.aborted) return { status: 'stopped', command: shown };
  if (result.timedOut) return { status: 'timed_out', command: shown };
  if (result.status !== 'passed') return { status: 'failed', command: shown, lines: tailOf(result.output) };
  if (NO_TESTS.test(result.output)) return { status: 'failed', command: shown, lines: tailOf(result.output), reason: 'no tests found' };
  return { status: 'passed', command: shown };
}
