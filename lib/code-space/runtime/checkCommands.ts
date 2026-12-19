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
  const tokens = command.trim().split(/\s+/).filter(Boolean);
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
