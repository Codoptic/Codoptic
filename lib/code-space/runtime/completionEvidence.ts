/**
 * Evidence gate for "done" (Cline's submit_and_exit rule: submit only after observed evidence;
 * Claude Code's Stop-hook typecheck). After source edits, a successful completion needs a
 * passing test, typecheck, lint or build run since the last edit, when the workspace has one.
 *
 * The gate nudges once rather than blocking for ever: a model that has a good reason to finish
 * without running anything (no runnable checks, sandbox limits) says so in its summary and the
 * second attempt is accepted.
 */
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const VALIDATION_COMMAND =
  /\b(?:test|tests|vitest|jest|mocha|pytest|unittest|tsc|typecheck|type-check|lint|eslint|ruff|mypy|pyright|flake8|build|compile|compileall|check|clippy|vet|rspec|phpunit)\b|cargo\s+(?:test|check|build|clippy)|go\s+(?:test|build|vet)|--test\b/i;

/** Programs that only read or print. Their arguments can name a check word ("grep -n test") without running one. */
const READ_ONLY_PROGRAMS = new Set([
  'grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'less', 'more', 'echo', 'printf', 'ls', 'find',
  'awk', 'sed', 'wc', 'file', 'stat', 'which', 'type', 'git', 'diff',
]);

export function isValidationCommand(command: string): boolean {
  const program = (command.trim().split(/\s+/)[0] ?? '').replace(/^.*\//, '');
  if (READ_ONLY_PROGRAMS.has(program)) return false; // audit GM-5
  return VALIDATION_COMMAND.test(command);
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** Whether the workspace root has something to run: a real npm script, a TS/Python/Rust/Go project. */
export async function workspaceHasValidation(root: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    const scripts = pkg.scripts ?? {};
    for (const name of ['test', 'typecheck', 'type-check', 'lint', 'build', 'check']) {
      const body = scripts[name];
      if (body && !/no test specified/i.test(body)) return true;
    }
  } catch {
    // no package.json, or unreadable: fall through to the other markers
  }
  for (const marker of ['tsconfig.json', 'pytest.ini', 'pyproject.toml', 'tox.ini', 'Cargo.toml', 'go.mod']) {
    if (await exists(path.join(root, marker))) return true;
  }
  return false;
}

const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|specs?)\/|\.(?:test|spec)\.[a-z]+$|_test\.[a-z]+$|(?:^|\/)test_[^/]+$/i;
/** The request asks for tests to be written ("add a regression test"), not merely run. */
const ASKS_FOR_TESTS = /\b(?:add|write|create|include|extend|cover)\b[^.\n]{0,80}\b(?:tests?|specs?|test cases?)\b/i;

export function requestAsksForTests(task: string): boolean {
  return ASKS_FOR_TESTS.test(task);
}

/**
 * The request names a test as the thing to change ("fix the failing test", "update the tests", "add a test"). The verb must sit right
 * before the test, so "fix the bug and tell me how many tests pass" does not count.
 */
const CHANGES_A_TEST = /\b(?:add|write|create|change|update|fix|edit|rewrite|modify|adjust|correct|extend|cover)\s+(?:(?:the|a|an|that|this|these|those|my|our|its|existing|failing|broken|old|new|unit|wrong|flaky)\s+){0,3}(?:tests?|specs?|test cases?|assertions?)\b/i;

export function requestAllowsTestEdit(task: string): boolean {
  return CHANGES_A_TEST.test(task);
}

export function isTestPath(file: string): boolean {
  return TEST_PATH.test(file.replace(/\\/g, '/'));
}

export class CompletionEvidence {
  private editsSinceValidation = 0;
  private nudged = false;
  private testsRequested = false;
  private editedAny = false;
  private editedTest = false;
  private testNudged = false;

  /** Record the request so completion can be held until an explicitly requested deliverable exists. */
  noteTask(task: string): void {
    this.testsRequested = requestAsksForTests(task);
  }

  noteEditedPath(file: string): void {
    this.editedAny = true;
    if (isTestPath(file)) this.editedTest = true;
  }
  private hasValidation: boolean | null = null;

  noteEdit(): void {
    this.editsSinceValidation += 1;
  }

  noteValidationPassed(): void {
    this.editsSinceValidation = 0;
  }

  /** The reason to hold a successful completion back, or null to accept it. Nudges at most once. */
  async check(root: string): Promise<string | null> {
    if (this.testsRequested && this.editedAny && !this.editedTest && !this.testNudged) {
      this.testNudged = true;
      return 'Cannot complete yet: the request asks you to add tests, and no test file has been created or edited. Add the test to the project\'s existing test file or directory (match its framework and naming), run it, and only then call attempt_completion. If a test genuinely cannot be added, say why in the summary.';
    }
    if (this.editsSinceValidation === 0 || this.nudged) return null;
    this.hasValidation ??= await workspaceHasValidation(root);
    if (!this.hasValidation) return null;
    this.nudged = true;
    return 'Cannot complete yet: you changed source files and no test, typecheck, lint or build has passed since your last edit. Run the most specific check for what you changed (a single test file first, then the typecheck or wider suite) and fix what it reports. If nothing can be run here, call attempt_completion again and state in the summary why the change is unverified.';
  }
}
