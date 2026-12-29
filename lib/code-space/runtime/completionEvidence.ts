/**
 * Evidence gate for "done" (Cline's submit_and_exit rule: submit only after observed evidence;
 * Claude Code's Stop-hook typecheck). After source edits, a successful completion needs a
 * passing test, typecheck, lint or build run since the last edit, when the workspace has one.
 *
 * The gate nudges once rather than blocking for ever: a model that has a good reason to finish
 * without running anything (no runnable checks, sandbox limits) says so in its summary and the
 * second attempt is accepted.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isNonCode } from './validationBaseline';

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

/** Whether the workspace root has something to run: a real npm script, a TS/Python/Rust/Go project. Synchronous, so the work ledger can ask too. */
export function workspaceHasValidationSync(root: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    const scripts = pkg.scripts ?? {};
    for (const name of ['test', 'typecheck', 'type-check', 'lint', 'build', 'check']) {
      const body = scripts[name];
      if (body && !/no test specified/i.test(body)) return true;
    }
  } catch {
    // no package.json, or unreadable: fall through to the other markers
  }
  return ['tsconfig.json', 'pytest.ini', 'pyproject.toml', 'tox.ini', 'Cargo.toml', 'go.mod'].some((marker) => existsSync(path.join(root, marker)));
}

export async function workspaceHasValidation(root: string): Promise<boolean> {
  return workspaceHasValidationSync(root);
}

const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|specs?)\/|\.(?:test|spec)\.[a-z]+$|_test\.[a-z]+$|(?:^|\/)test_[^/]+$/i;
/** Files the request names ("in src/api.mjs", "only `lib/cart.ts`"), by path with an extension. */
export function namedFilesOf(task: string): string[] {
  return [...task.matchAll(/(?:^|[\s`'"(])((?:[\w.-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|swift|css|scss|html|vue|svelte|json|ya?ml|toml|md))\b/g)].map((match) => match[1]!.replace(/^\.\//, ''));
}

/**
 * A created source file the request did not name, when it named the file or files the change belongs in. Tests and docs are not counted
 * (a test is its own rule). Returns the created paths worth a reminder, or an empty list. The reminder itself says "unless the request
 * needs a separate file": the model reads the request, so no word list decides that here.
 */
export function unnamedNewFiles(task: string, created: string[]): string[] {
  // A saved plan is what the change follows, never where it goes: a build from one was told to put its code in the plan.
  const named = namedFilesOf(task).filter((file) => !file.startsWith('.agent/'));
  if (named.length === 0) return [];
  return created.filter((file) => !isTestPath(file) && !/\.(?:md|txt|json|ya?ml|toml)$/i.test(file) && !named.some((item) => file === item || file.endsWith(`/${item}`)));
}

export function isTestPath(file: string): boolean {
  return TEST_PATH.test(file.replace(/\\/g, '/'));
}

/** A completion after unchecked source edits is sent back this many times; then it goes through as needs review (F2). */
export const MAX_EVIDENCE_HOLDS = 2;

export class CompletionEvidence {
  private editsSinceValidation = 0;
  private holds = 0;
  private editedAny = false;
  private editedTest = false;
  private testNudged = false;


  noteEditedPath(file: string): void {
    this.editedAny = true;
    if (isTestPath(file)) this.editedTest = true;
  }
  private hasValidation: boolean | null = null;

  /**
   * An edit that needs a check before "done". Prose and images cannot pass or fail a check: re-bench sys15 edited only
   * SPEC.md, was held here, and ran the project's whole build (which reinstalled the client's packages) to satisfy it.
   * An edit whose paths are unknown counts.
   */
  noteEdit(paths: string[] = []): void {
    if (paths.length && paths.every(isNonCode)) return;
    this.editsSinceValidation += 1;
  }

  noteValidationPassed(): void {
    this.editsSinceValidation = 0;
  }

  /**
   * The reason to hold a successful completion back, or null to accept it. Holds at most MAX_EVIDENCE_HOLDS times.
   * `canRunChecks` is false where the person reviews each change first: the run may not run a check there, so asking for one sent
   * the model round in circles until the holds ran out.
   */
  async check(root: string, canRunChecks = true): Promise<string | null> {
    if (!canRunChecks || this.editsSinceValidation === 0) return null;
    this.hasValidation ??= await workspaceHasValidation(root);
    if (!this.hasValidation || this.holds >= MAX_EVIDENCE_HOLDS) return null;
    this.holds += 1;
    return 'Cannot complete yet: you changed source files and no test, typecheck, lint or build has passed since your last edit. Run the most specific check for what you changed (a single test file first, then the typecheck or wider suite) and fix what it reports. If nothing can be run here, say so in the summary. After two holds the run finishes as needs review and says what was not checked.';
  }

  /** Set once the holds are used up with source still unchecked: the run then ends as needs review and says so. */
  uncheckedReason(): string | null {
    if (this.holds < MAX_EVIDENCE_HOLDS || this.editsSinceValidation === 0) return null;
    return 'source files were changed, and no test, typecheck, lint or build has passed since.';
  }
}
