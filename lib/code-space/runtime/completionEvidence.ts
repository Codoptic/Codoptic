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

export function isValidationCommand(command: string): boolean {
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

export class CompletionEvidence {
  private editsSinceValidation = 0;
  private nudged = false;
  private hasValidation: boolean | null = null;

  noteEdit(): void {
    this.editsSinceValidation += 1;
  }

  noteValidationPassed(): void {
    this.editsSinceValidation = 0;
  }

  /** The reason to hold a successful completion back, or null to accept it. Nudges at most once. */
  async check(root: string): Promise<string | null> {
    if (this.editsSinceValidation === 0 || this.nudged) return null;
    this.hasValidation ??= await workspaceHasValidation(root);
    if (!this.hasValidation) return null;
    this.nudged = true;
    return 'Cannot complete yet: you changed source files and no test, typecheck, lint or build has passed since your last edit. Run the most specific check for what you changed (a single test file first, then the typecheck or wider suite) and fix what it reports. If nothing can be run here, call attempt_completion again and state in the summary why the change is unverified.';
  }
}
