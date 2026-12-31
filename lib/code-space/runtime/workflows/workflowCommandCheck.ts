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
/** A count of passed tests anywhere in the output: one package of a workspace may have none while another ran. */
const RAN = /\b[1-9]\d* passed\b|#\s*pass\s+[1-9]/i;
/** Tests that were skipped or left to do, in the common runners' wording. Alone, they mean nothing was tested. */
const SKIPPED = /\b[1-9]\d* (?:skipped|todo|pending)\b|#\s*(?:skip|todo)\s+[1-9]/i;
const TEST_PROGRAMS = /^(test|vitest|jest|pytest|mocha|ava|tap|--test)$/;
/** The output of a test runner's summary, so that "3 skipped" from a build tool or "2 pending" from a migration is not read as tests. */
const TEST_SUMMARY = /\bTests?\s*[:\s]\s*\d+|\bTest Files\b|#\s*tests\s+\d+|\b\d+ (?:passing|failing)\b|\b\d+ skipped, \d+ total\b|\b\d+ skipped in \d/i;
const OPERATOR = /[&|;<>`$()]/;
const REFUSED_OPERATOR = 'a command check runs one program, so use several check: command: lines instead of && | ; < > or $( )';

export type SplitResult = { ok: true; program: string; args: string[] } | { ok: false; reason: string };

/**
 * Splits a command check into its program and arguments, the way a shell reads quotes: "two words" and 'a b' are one argument,
 * a backslash outside quotes escapes the next character. A shell operator outside quotes is refused, and so is an unclosed quote.
 */
export function splitCommand(text: string): SplitResult {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === '\\' && (text[index + 1] === '"' || text[index + 1] === '\\')) {
        word += text[index + 1];
        index += 1;
      } else word += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
      continue;
    }
    if (char === '\\' && index + 1 < text.length) {
      word += text[index + 1];
      index += 1;
      inWord = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
      continue;
    }
    if (OPERATOR.test(char)) return { ok: false, reason: REFUSED_OPERATOR };
    word += char;
    inWord = true;
  }
  if (quote) return { ok: false, reason: 'a quote is not closed' };
  if (inWord) words.push(word);
  const [program, ...args] = words;
  if (!program) return { ok: false, reason: 'the command is empty' };
  return { ok: true, program, args };
}

/** The one program a command check runs, or null when the text is not a plain command. */
export function commandOf(text: string): TerminalCommand | null {
  const split = splitCommand(text);
  if (!split.ok) return null;
  return { kind: 'test', command: split.program, args: split.args, reason: 'a workflow step check' };
}

export const defaultCommandCheckDeps: CommandCheckDeps = {
  run: (command, dir, signal, allowRisky) => new TerminalRunner().run({ ...command, timeoutMs: CHECK_LIMIT_MS }, dir, signal, { allowRisky }),
  bring: (root, dir) => {
    bringEssentials(root, dir);
  },
};

export async function runCommandCheck(input: CommandCheckInput, given: Partial<CommandCheckDeps> = {}): Promise<CommandCheckOutcome> {
  const deps = { ...defaultCommandCheckDeps, ...given };
  const split = splitCommand(input.command);
  if (!split.ok) return { status: 'failed', command: input.command.trim(), lines: [], reason: split.reason };
  const command: TerminalCommand = { kind: 'test', command: split.program, args: split.args, reason: 'a workflow step check' };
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
  // Nothing ran: no passed-test count anywhere. An empty run of a test command is nothing run too; a silent lint is not.
  const nothingRan = !RAN.test(result.output) && (NO_TESTS.test(result.output) || (result.output.trim() === '' && [command.command, ...command.args].some((word) => TEST_PROGRAMS.test(word))));
  if (nothingRan) return { status: 'failed', command: shown, lines: tailOf(result.output), reason: 'no tests found' };
  // Only skipped tests and no passed one: the command ran, but it tested nothing. Some passed and some skipped still counts.
  const isTestRun = [command.command, ...command.args].some((word) => TEST_PROGRAMS.test(word)) || TEST_SUMMARY.test(result.output);
  if (!RAN.test(result.output) && SKIPPED.test(result.output) && isTestRun) return { status: 'failed', command: shown, lines: tailOf(result.output), reason: 'only skipped tests ran' };
  return { status: 'passed', command: shown };
}
