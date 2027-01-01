import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Code checks for a saved example. They run first and cost nothing: a case with checks is decided by them, and the judge is not
 * asked. A check reads the run's own answer, the tools it used, or a file inside the run's copy; it never runs a command.
 */
export type EvalCheck =
  | { kind: 'contains'; text: string }
  | { kind: 'pattern'; pattern: string }
  | { kind: 'fileExists'; path: string }
  | { kind: 'toolUsed'; tool: string };

export const MAX_CHECKS = 20;
export const MAX_CHECK_TEXT = 500;

export interface CheckContext {
  answer: string;
  toolsUsed: string[];
  /** The run's copy. A file check resolves inside it and nowhere else. */
  dir: string;
}

export interface CheckResult {
  passed: boolean;
  failed: string[];
}

/** Returns a reason when a check cannot be kept, or null when it can. */
export function checkProblem(check: EvalCheck): string | null {
  if (check.kind === 'contains' || check.kind === 'fileExists' || check.kind === 'toolUsed') {
    const value = check.kind === 'contains' ? check.text : check.kind === 'fileExists' ? check.path : check.tool;
    if (!value.trim() || value.length > MAX_CHECK_TEXT) return 'A check needs text of 1 to 500 characters.';
    if (check.kind === 'fileExists' && (path.isAbsolute(value) || value.split(/[\\/]/).includes('..'))) return 'A file check must name a file inside the copy.';
    return null;
  }
  if (!check.pattern.trim() || check.pattern.length > 200) return 'A pattern needs 1 to 200 characters.';
  try {
    new RegExp(check.pattern);
    return null;
  } catch {
    return 'A pattern must be a valid regular expression.';
  }
}

function label(check: EvalCheck): string {
  if (check.kind === 'contains') return `contains "${check.text}"`;
  if (check.kind === 'pattern') return `matches /${check.pattern}/`;
  if (check.kind === 'fileExists') return `file exists "${check.path}"`;
  return `tool used "${check.tool}"`;
}

function holds(check: EvalCheck, context: CheckContext): boolean {
  if (check.kind === 'contains') return context.answer.includes(check.text);
  if (check.kind === 'toolUsed') return context.toolsUsed.includes(check.tool);
  if (check.kind === 'pattern') {
    try {
      return new RegExp(check.pattern).test(context.answer);
    } catch {
      return false;
    }
  }
  if (!context.dir) return false;
  const root = path.resolve(context.dir);
  const target = path.resolve(root, check.path);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return false;
  return existsSync(target);
}

export function runChecks(checks: EvalCheck[], context: CheckContext): CheckResult {
  const failed = checks.filter((check) => !holds(check, context)).map(label);
  return { passed: failed.length === 0, failed };
}
