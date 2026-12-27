/**
 * What a failed test run says, read from the runner's own output: which test files failed, and which tests hit their time limit. A
 * test that fails in the run and passes when its file runs alone is unsteady, not a regression the run caused. Only the named runners
 * print in these shapes; for any other runner nothing is re-run.
 */
import type { TerminalCommand } from './terminalPolicy';

const TEST_FILE = /\.[cm]?[jt]sx?$|\.py$/;

/** Test files the output names as failed: vitest (FAIL file > name), jest (FAIL file), pytest (FAILED file::name). */
export function failingTestFiles(output: string): string[] {
  const files = new Set<string>();
  for (const match of output.matchAll(/^\s*FAIL\s+(\S+?)(?:\s+>.*)?\s*$/gm)) if (TEST_FILE.test(match[1] ?? '')) files.add(match[1]!);
  for (const match of output.matchAll(/^FAILED (\S+?)::/gm)) files.add(match[1]!);
  return [...files];
}

/** Tests that hit their time limit, named from the failure heading the runner printed for them. */
export function timedOutTestNames(output: string): string[] {
  const names: string[] = [];
  let heading = '';
  for (const line of output.split(/\r?\n/)) {
    const vitest = /^\s*FAIL\s+\S+ > (.+?)\s*$/.exec(line);
    const jest = /^\s*● (.+?)\s*$/.exec(line);
    if (vitest) heading = vitest[1]!;
    else if (jest) heading = jest[1]!;
    if (/Test timed out in \d+ms|Exceeded timeout of \d+ ms/.test(line) && heading && !names.includes(heading)) names.push(heading);
  }
  return names;
}

/**
 * The command that runs only the given failed test files, or null when this runner cannot be told to. An npm script takes the files
 * after `--`; pytest and the others take them as arguments.
 */
export function aloneCommand(command: TerminalCommand, files: string[]): TerminalCommand | null {
  if (command.kind !== 'test' || !files.length) return null;
  if (command.command === 'python3' && command.args.includes('pytest')) return { ...command, args: [...command.args, ...files] };
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(command.command)) return { ...command, args: [...command.args, '--', ...files] };
  return null;
}
