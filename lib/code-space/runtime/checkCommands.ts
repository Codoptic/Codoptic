/**
 * Names the runtime uses for the "checks" it reports (audit GM-2). Shared so the validation runner and the
 * supervisor agree on what a placeholder or a syntax-only run is.
 */
/** The sentinel run recorded when no test or build command was detected. It ran nothing. */
export const MANUAL_REVIEW_COMMAND = 'manual review';
/** The fallback run: a syntax check of the changed files. Not a test or a build. */
export const SYNTAX_CHECK_COMMAND = 'syntax check (changed files)';

/** Programs that are a check on their own, whatever their arguments. */
const CHECK_PROGRAMS = new Set(['vitest', 'jest', 'mocha', 'pytest', 'tsc', 'eslint', 'ruff', 'mypy', 'pyright', 'tox', 'gradlew', 'mvn']);
/** Programs whose check is named by the first argument. */
const CHECK_SUBCOMMANDS: Record<string, Set<string>> = {
  cargo: new Set(['test', 'check', 'build', 'clippy']),
  go: new Set(['test', 'vet', 'build']),
  make: new Set(['test', 'check', 'build', 'lint', 'typecheck']),
  gradle: new Set(['test', 'check', 'build']),
};
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'npx']);
const CHECK_SCRIPTS = new Set(['test', 'lint', 'build', 'typecheck', 'check']);

/**
 * Whether a command the agent ran is a recognised test, build, typecheck or lint run (audit GM-2). It reads the
 * program and its arguments, not the paths: a script named "no-test-command/validate.py" is not a test run.
 * This is stricter than isValidationCommand, which decides when to nudge about evidence, not what counts as passed.
 */
export function isRecognisedCheckCommand(command: string): boolean {
  // The folder it runs in and the variables set for it do not change what it is: `cd app && CI=1 npm test`.
  const tokens = command.trim().replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*&&\s*/, '').replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s;&|"']*)\s+)+/, '').split(/\s+/).filter(Boolean);
  const program = (tokens[0] ?? '').replace(/^.*\//, '');
  const args = tokens.slice(1).filter((token) => !token.startsWith('-'));
  if (!program) return false;
  if (CHECK_PROGRAMS.has(program)) return true;
  if (PACKAGE_MANAGERS.has(program)) {
    // npm test, npm run lint, npx vitest, pnpm -r test ...: a check script or checker named anywhere in the arguments.
    return args.some((arg) => CHECK_SCRIPTS.has(arg) || CHECK_PROGRAMS.has(arg));
  }
  if (CHECK_SUBCOMMANDS[program]) return args[0] !== undefined && CHECK_SUBCOMMANDS[program].has(args[0]);
  if (program === 'python' || program === 'python3') {
    const moduleIndex = tokens.indexOf('-m');
    return moduleIndex >= 0 && ['pytest', 'unittest', 'tox', 'compileall', 'mypy', 'ruff'].includes(tokens[moduleIndex + 1] ?? '');
  }
  if (program === 'node') return tokens.includes('--test');
  return false;
}

/**
 * Whether a test command's own output says it ran no tests ("tests 0", "No tests found", "collected 0 items", "[no test files]"). Such a
 * run exited 0 and checked nothing, so it must not be reported as a check that passed. Each pattern is anchored to the shape the runner
 * prints, so a line that only mentions "0 tests" in prose does not match.
 */
export function ranNoTests(output: string): boolean {
  if (!output) return false;
  return [
    /^\s*(?:ℹ|#) tests 0\s*$/m, // node --test, and its TAP form (the default on Node 22 when not a terminal)
    /No (?:affected )?test files found/i, // vitest, and vitest related
    /^\s*Tests\s+no tests\b/im, // vitest
    /No tests found/i, // jest
    /\bno tests ran\b/i, // pytest
    /^collected 0 items\b/m, // pytest
    /^\s*0 passing\b/m, // mocha
    /^Ran 0 tests\b/m, // unittest
    /\[no tests to run\]|\[no test files\]/, // go
    /^running 0 tests\b/m, // cargo
  ].some((pattern) => pattern.test(output));
}

/**
 * Whether a test command's own output reports failing tests. A command can still exit 0 then: `npm test 2>&1 | tail -40` reports the exit
 * code of `tail`, not of the tests. Each pattern is the shape one runner prints with a failure count above zero, so prose that mentions
 * "failed" does not match.
 */
export function testsFailedInOutput(output: string): boolean {
  if (!output) return false;
  const count = (pattern: RegExp): boolean => {
    const match = output.match(pattern);
    return Boolean(match && Number(match[1]) > 0);
  };
  return (
    count(/^\s*(?:ℹ|#) fail (\d+)\s*$/m) || // node --test, TAP
    /^\s*✖ failing tests:/m.test(output) || // node --test, when `| tail` cut the summary off
    /^\s*✖ .+ \(\d+(?:\.\d+)?ms\)\s*$/m.test(output) || // node --test: one failed test with its timing
    count(/\bTests?:?\s+(\d+) failed\b/) || // vitest, jest
    count(/\bTest Files\s+(\d+) failed\b/) || // vitest
    count(/^=+ (?:.*, )?(\d+) failed\b/m) || // pytest
    count(/^\s*(\d+) failing\b/m) || // mocha
    /^FAILED \((?:failures|errors)=\d+/m.test(output) || // unittest
    /^--- FAIL: /m.test(output) || // go
    /^test result: FAILED\b/m.test(output) // cargo
  );
}

/**
 * Whether a test run's own summary says every test was skipped and none passed or failed (vitest "Tests  3 skipped (3)", jest
 * "3 skipped, 3 total", pytest "3 skipped in", TAP "# skipped 3" with "# pass 0"). Such a run exits 0 and proves nothing, so it is not a
 * pass. A run where some tests passed is left alone: a skipped test beside passing ones is normal.
 */
export function testsAllSkipped(output: string): boolean {
  if (!output) return false;
  const skipped = Array.from(output.matchAll(/\b(\d+) skipped\b/g), (match) => Number(match[1])).reduce((sum, n) => sum + n, 0)
    + Number(/^\s*# skipped (\d+)\s*$/m.exec(output)?.[1] ?? 0);
  const passed = Array.from(output.matchAll(/\b(\d+) passed\b/g), (match) => Number(match[1])).reduce((sum, n) => sum + n, 0)
    + Number(/^\s*# pass (\d+)\s*$/m.exec(output)?.[1] ?? 0);
  return skipped > 0 && passed === 0 && !testsFailedInOutput(output) && !/\b[1-9]\d* failed\b/.test(output);
}

const FAILED_NAME_CHARS = 80;
/** Names shown with a failure; the rest are counted, and the full output is in the artifact. */
export const FAILED_NAMES_SHOWN = 20;

/**
 * The names of the tests that failed, read from a failed test command's own output, for the line that tells the person what still
 * fails. Each pattern is the shape one runner prints for one failed test; the list is deduplicated and shortened. `total` counts every
 * name found, so the caller can say how many were left out.
 */
export function failedTestList(output: string): { names: string[]; total: number } {
  if (!output) return { names: [], total: 0 };
  const found: string[] = [];
  const add = (name: string | undefined) => {
    const clean = (name ?? '').replace(/\s+/g, ' ').trim();
    const short = clean.length > FAILED_NAME_CHARS ? clean.slice(0, FAILED_NAME_CHARS - 1) + '…' : clean;
    if (clean && !found.includes(short)) found.push(short);
  };
  for (const match of output.matchAll(/^\s*✖ (?!failing tests:)(.+?) \(\d+(?:\.\d+)?ms\)\s*$/gm)) add(match[1]); // node --test
  for (const match of output.matchAll(/^\s*not ok \d+ - (?!.*# (?:TODO|SKIP)\b)(.+?)\s*$/gm)) add(match[1]); // node --test, TAP
  for (const match of output.matchAll(/^\s*FAIL\s+\S+ > (.+?)\s*$/gm)) add(match[1]); // vitest
  for (const match of output.matchAll(/^\s*✕ (.+?)(?: \(\d+ ?ms\))?\s*$/gm)) add(match[1]); // jest
  for (const match of output.matchAll(/^FAILED (\S+?)(?: - .*)?$/gm)) add(match[1]); // pytest
  for (const match of output.matchAll(/^--- FAIL: (\S+)/gm)) add(match[1]); // go
  for (const match of output.matchAll(/^test (\S+) \.\.\. FAILED$/gm)) add(match[1]); // cargo
  return { names: found.slice(0, FAILED_NAMES_SHOWN), total: found.length };
}

export function failedTestNames(output: string): string[] {
  return failedTestList(output).names;
}

/** The failing names, up to twenty, then how many more there are and where the full output is. */
export function failedNamesLine(failed: { names: string[]; total: number; artifactId?: string }): string {
  const more = failed.total - failed.names.length;
  return `${failed.names.join('; ')}${more > 0 ? `; and ${more} more${failed.artifactId ? `, in artifact ${failed.artifactId}` : ''}` : ''}`;
}

/** The artifact a clipped output names for its full text, from the notice the clip left in it. */
export function artifactIdOf(output: string): string | undefined {
  return output.match(/read_artifact id=([^\s\]]+)/)?.[1];
}
