import type { WorkflowStep } from './workflowFormat';

/**
 * What a step's helper is told, and how its reply is checked. Kept apart from the scheduler so the wording and the
 * retry rules can be read and tested on their own.
 */

export const MAX_ITEMS = 200;
const MAX_RESULT_CHARS = 20_000;

/** A failure a second try may clear: a model limit, or a connection that dropped. */
const RETRYABLE = /rate.?limit|usage limit|quota|too many requests|\b429\b|overloaded|\b503\b|\b529\b|ECONNRESET|socket hang up|connection (?:was )?(?:closed|reset|dropped|lost)|fetch failed|network error/i;
/** A failure that means the model or account has run out for now: the run pauses, so Resume can go on later. */
const LIMIT = /rate.?limit|usage limit|quota|too many requests|\b429\b|limit reached/i;

export function isRetryable(reason: string): boolean {
  return RETRYABLE.test(reason);
}

export function isLimit(reason: string): boolean {
  return LIMIT.test(reason);
}

export function itemText(item: unknown): string {
  return typeof item === 'string' ? item : JSON.stringify(item);
}

export interface PromptParts {
  step: WorkflowStep;
  inputs: Record<string, string>;
  /** The text of each step result this step uses, by step id. */
  results: Record<string, string>;
  item?: { value: unknown; index: number; total: number };
}

/** The task a helper gets for one step. The first line names the step, which is how a run and its log refer to it. */
export function renderPrompt(parts: PromptParts): string {
  const { step } = parts;
  const where = parts.item ? ` (item ${parts.item.index + 1} of ${parts.item.total})` : '';
  const lines = [`Workflow step "${step.id}"${where}.`];
  if (step.mode === 'write') {
    lines.push(step.files?.length ? `You may change only these files: ${step.files.join(', ')}.` : 'You may change files. Change only what the step asks for.');
  } else {
    lines.push('Read only: do not change any file.');
  }
  const fill = (token: string): string => {
    const input = /^input\.(.+)$/.exec(token);
    if (input) return parts.inputs[input[1]!] ?? '';
    const result = /^result\.(.+)$/.exec(token);
    if (result) return (parts.results[result[1]!] ?? '').slice(0, MAX_RESULT_CHARS);
    if (token === 'item') return parts.item ? itemText(parts.item.value) : '';
    return '';
  };
  lines.push('', step.does.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_all, token: string) => fill(token.trim())));
  if (step.check.kind === 'list') lines.push('', `Reply with only a JSON array of up to ${MAX_ITEMS} items, and nothing else.`);
  return lines.join('\n');
}

/** The JSON array in a reply, or null. Code fences and a sentence before or after the array are allowed. */
export function parseList(reply: string): unknown[] | null {
  const start = reply.indexOf('[');
  const end = reply.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    const value: unknown = JSON.parse(reply.slice(start, end + 1));
    if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
    return value;
  } catch {
    return null;
  }
}

/** The task of the checker that reads a review step's result. It replies PASS or FAIL on its first line. */
export function reviewPrompt(stepId: string, what: string, result: string): string {
  return [
    `Check a result of a workflow (the step named "${stepId}" in this workflow, not a step to run).`,
    `Check this: ${what}.`,
    'Start your reply with PASS or FAIL on its own line, then one line of reason.',
    '',
    `Result to check:\n${result.slice(0, MAX_RESULT_CHARS)}`,
  ].join('\n');
}

export function verdictOf(reply: string): { pass: boolean; reason: string } {
  const lines = reply.trim().split('\n').filter((line) => line.trim());
  const verdictLine = lines.find((line) => /\b(PASS|FAIL)\b/i.test(line)) ?? lines[0] ?? '';
  const words = verdictLine.match(/\b(PASS|FAIL)\b/gi)?.map((word) => word.toUpperCase()) ?? [];
  const pass = words.length === 1 && words[0] === 'PASS';
  const reason = lines.filter((line) => line !== verdictLine).join(' ').trim() || verdictLine.trim() || 'no reason given';
  return { pass, reason: reason.slice(0, 400) };
}
