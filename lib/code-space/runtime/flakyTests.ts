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
  // Playwright: "  1) [chromium] › tests/login.spec.ts:3:5 › login › works".
  for (const match of output.matchAll(/^\s*\d+\) (?:\[[^\]]+\] › )?(\S+?\.[cm]?[jt]sx?):\d+:\d+ ›/gm)) files.add(match[1]!);
  return [...files];
}

/** Go's top-level test names that failed: `--- FAIL: TestAdd (0.00s)`, with subtests such as `TestAdd/negative` counted under TestAdd. */
export function failingGoTests(output: string): string[] {
  return [...new Set(Array.from(output.matchAll(/^\s*--- FAIL: (Test[^\s/]+)/gm), (match) => match[1]!))];
}

/** Cargo's tests that failed: `test tests::adds ... FAILED`. */
export function failingCargoTests(output: string): string[] {
  return [...new Set(Array.from(output.matchAll(/^test (\S+) \.\.\. FAILED$/gm), (match) => match[1]!))];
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
  if ((command.kind !== 'test' && command.kind !== 'e2e') || !files.length) return null;
  if (command.command === 'python3' && command.args.includes('pytest')) return { ...command, args: [...command.args, ...files] };
  if (command.command === 'npx' && command.args[0] === 'playwright') return { ...command, args: [...command.args, ...files] };
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(command.command)) return { ...command, args: [...command.args, '--', ...files] };
  return null;
}

/**
 * What a failed run re-runs alone, and the names it re-runs: Go and Cargo by test name, the others by file. Null when this runner
 * cannot be told to run only what failed. A Cargo run with several failures is not re-run: its filter takes one name exactly.
 */
export function rerunFor(command: TerminalCommand, output: string): { targets: string[]; alone: TerminalCommand } | null {
  if (command.command === 'go' && command.args[0] === 'test') {
    const names = failingGoTests(output);
    if (!names.length) return null;
    const packages = command.args.filter((word) => word === '.' || word.startsWith('./'));
    return { targets: names, alone: { ...command, args: ['test', '-count=1', '-run', `^(?:${names.join('|')})$`, ...(packages.length ? packages : ['./...'])] } };
  }
  if (command.command === 'cargo' && command.args[0] === 'test') {
    const names = failingCargoTests(output);
    if (names.length !== 1) return null;
    return { targets: names, alone: { ...command, args: [...command.args, '--', '--exact', names[0]!] } };
  }
  const files = failingTestFiles(output);
  const alone = aloneCommand(command, files);
  return alone ? { targets: files, alone } : null;
}
