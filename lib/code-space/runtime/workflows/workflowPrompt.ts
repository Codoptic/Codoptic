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

export type Verdict = 'pass' | 'fail' | 'unclear';

/** A line with its markdown, quotes and a leading label ("Verdict:", "Result:") taken off, so **PASS**, `PASS` and "Result: PASS" read as PASS. */
const bare = (line: string): string => line.replace(/[*_`#>]/g, '').replace(/^\s*(?:(?:verdict|result|outcome|review|status|check)\s*[:\-–]\s*)/i, '').trim();
/** A pass that is denied: "not pass", "does not pass", "not a PASS", "could not pass", "fails to pass". */
const DENIED_PASS = /\b(?:not|no|never|isn'?t|doesn'?t|don'?t|does not|did not|do not|could not|cannot|can'?t|fails? to|failed to)\s+(?:a\s+|be\s+|really\s+|yet\s+)?(?:\w+\s+){0,2}?pass(?:es|ed|ing)?\b/i;

/** The verdict line: PASS or FAIL alone, or followed by punctuation and a reason ("PASS: ...", "PASS, ...", "PASS. ..."). */
const VERDICT_LINE = /^(PASS|FAIL)\b(?:\s*[:.,;!\-–]\s*.*|\s*)$/i;

/**
 * Reads a review reply from its verdict line: the first line that is PASS or FAIL on its own, or with punctuation and a reason. A
 * denial ("not pass") counts only inside that line, or in the whole reply when there is no such line, so a reason may mention
 * failing. A later line that is itself a FAIL verdict still fails the review. Anything else is unclear, and the caller asks once more.
 */
export function classifyVerdict(reply: string): { verdict: Verdict; reason: string } {
  const raw = reply.trim().split('\n').filter((line) => line.trim());
  const lines = raw.map(bare);
  const verdictIndex = lines.findIndex((line) => VERDICT_LINE.test(line));
  const verdictLine = verdictIndex >= 0 ? lines[verdictIndex]! : '';
  const reason = (raw.filter((_line, index) => index !== verdictIndex).join(' ').trim() || raw[verdictIndex]?.trim() || 'no reason given').slice(0, 400);
  if (lines.some((line) => /^FAIL\b/i.test(line))) return { verdict: 'fail', reason };
  if (verdictIndex < 0) return { verdict: DENIED_PASS.test(reply) ? 'fail' : 'unclear', reason };
  if (DENIED_PASS.test(verdictLine)) return { verdict: 'fail', reason };
  // "It does not pass." and then PASS says both, so it is asked again. Words after the verdict are its reason, and may mention failing.
  if (/^PASS\b/i.test(verdictLine) && DENIED_PASS.test(raw.slice(0, verdictIndex).join('\n'))) return { verdict: 'unclear', reason };
  return { verdict: /^PASS\b/i.test(verdictLine) ? 'pass' : 'unclear', reason };
}

export function verdictOf(reply: string): { pass: boolean; reason: string } {
  const { verdict, reason } = classifyVerdict(reply);
  return { pass: verdict === 'pass', reason };
}
