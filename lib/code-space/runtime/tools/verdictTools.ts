import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext, ToolExecutionResult } from './context';

/** A quote shorter than this is too common to show the checker read the line (a brace, `return x;`). */
const MIN_QUOTE_CHARS = 12;
/** What a concern may carry back to the writer: every wrong claim with its evidence, not the first 300 characters. */
const MAX_CONCERN_CHARS = 8_000;

export interface VerdictCheck {
  claim: string;
  file: string;
  line?: number;
  quote: string;
  /** Undefined when the checker did not say: such a check is not counted. */
  holds: boolean | undefined;
}

type CheckProblem = { index: number; problem: string };

/**
 * Records a reviewer's verdict on its own context (audit H-05: prose cannot set it).
 *
 * A fact-check must also show its work: each claim it checked, with the source line that settles it, quoted. The quote is
 * looked up in the cited file, so a check the checker did not make cannot be recorded. Re-bench sys8: one checker read a
 * few files of a 73 KB spec, recorded "pass" with "all match" for whole modules, and the blind judge then found a demotion
 * window of 120 s stated as 12 s, a PNG field at the wrong offset and function defaults mixed up with environment
 * defaults. A check that does not hold makes the verdict "concerns", and its evidence goes back to the writer.
 */
export async function recordVerdict(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const verdict = call.input.verdict;
  if (verdict !== 'pass' && verdict !== 'concerns') {
    return { content: 'record_verdict needs "verdict" set to "pass" or "concerns".', isError: true, recoverable: true };
  }
  const concern = typeof call.input.concern === 'string' ? call.input.concern.trim() : '';
  const required = ctx.verdictEvidence?.minChecks ?? 0;
  if (!required) {
    ctx.recordedVerdict = verdict === 'pass'
      ? { status: 'pass' }
      : { status: 'concerns', concern: concern.slice(0, MAX_CONCERN_CHARS) || 'The reviewer raised concerns without detail.' };
    return { content: `Verdict recorded: ${verdict}.` };
  }

  const checks = readChecks(call.input.checks);
  const problems: CheckProblem[] = [];
  const settled: Array<VerdictCheck & { foundAt: number }> = [];
  // A claim the checker found wrong is reported even when its quote could not be found: the writer should look at it.
  const unverifiedWrong: VerdictCheck[] = [];
  for (const [index, check] of checks.entries()) {
    const found = check.holds === undefined ? 'holds is not true or false' : await locateQuote(ctx.root, check);
    if (typeof found === 'string') {
      problems.push({ index, problem: found });
      if (check.holds === false && check.claim) unverifiedWrong.push(check);
    } else settled.push({ ...check, foundAt: found });
  }
  if (settled.length < required) {
    const listed = problems.slice(0, 10).map(({ index, problem }) => `- check ${index + 1}: ${problem}`);
    return {
      content: [
        `Not recorded: a fact-check records at least ${required} checks whose quote is found in the cited file, and ${settled.length} of the ${checks.length} sent were.`,
        ...listed,
        'For each check, read the source the claim describes and copy one line of it exactly into quote, with its file and line number. Then call record_verdict again with every check.',
      ].join('\n'),
      isError: true,
      recoverable: true,
    };
  }

  const wrong = settled.filter((check) => check.holds === false);
  if (verdict === 'pass' && !wrong.length && !unverifiedWrong.length) {
    ctx.recordedVerdict = { status: 'pass' };
    return { content: `Verdict recorded: pass, on ${settled.length} checks found in the source.` };
  }
  const evidence = wrong.map((check) => `- ${check.claim} — the source says: \`${check.quote.trim()}\` (${check.file}:${check.foundAt})`);
  const text = [
    concern,
    ...(evidence.length ? [`Claims that do not hold (${evidence.length}):`, ...evidence] : []),
    ...(unverifiedWrong.length
      ? [`Claims the checker found wrong, without a source line it could quote (${unverifiedWrong.length}):`, ...unverifiedWrong.map((check) => `- ${check.claim} (${check.file || 'no file given'})`)]
      : []),
  ].filter(Boolean).join('\n');
  ctx.recordedVerdict = { status: 'concerns', concern: text.slice(0, MAX_CONCERN_CHARS) || 'The reviewer raised concerns without detail.' };
  return {
    content: verdict === 'pass'
      ? `Recorded as concerns, not pass: ${wrong.length + unverifiedWrong.length} of your checks do not hold.`
      : `Verdict recorded: concerns, on ${settled.length} checks found in the source.`,
  };
}

function readChecks(value: unknown): VerdictCheck[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const line = Number(record.line);
    return [{
      claim: typeof record.claim === 'string' ? record.claim.trim() : '',
      file: typeof record.file === 'string' ? record.file.trim() : '',
      line: Number.isFinite(line) && line > 0 ? Math.floor(line) : undefined,
      quote: typeof record.quote === 'string' ? record.quote : '',
      holds: record.holds === true || record.holds === 'true' ? true : record.holds === false || record.holds === 'false' ? false : undefined,
    }];
  });
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The line the quote starts on, or why it could not be found. Whitespace differences do not count. */
export async function locateQuote(root: string, check: Pick<VerdictCheck, 'claim' | 'file' | 'line' | 'quote'>): Promise<number | string> {
  if (!check.claim) return 'no claim given';
  if (!check.file) return 'no file given';
  const quote = squash(check.quote);
  if (quote.length < MIN_QUOTE_CHARS) return `quote "${quote}" is shorter than ${MIN_QUOTE_CHARS} characters`;
  const inside = (base: string, target: string) => target === base || target.startsWith(`${base}${path.sep}`);
  if (!inside(path.resolve(root), path.resolve(root, check.file))) return `${check.file} is outside the project`;
  let text: string;
  try {
    // Real paths too, so a link inside the project that points outside it is not followed.
    const base = await realpath(root);
    const absolute = await realpath(path.resolve(base, check.file));
    if (!inside(base, absolute)) return `${check.file} is outside the project`;
    text = await readFile(absolute, 'utf8');
  } catch {
    return `${check.file} could not be read`;
  }
  // The file as one line of single-spaced text, with where each source line starts in it, so a quote that runs over
  // several lines or differs only in spacing is still found.
  const starts: number[] = [];
  let flat = '';
  for (const line of text.split(/\r?\n/)) {
    starts.push(flat.length);
    const squashed = squash(line);
    if (squashed) flat += `${squashed} `;
  }
  const lineAt = (offset: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  const found: number[] = [];
  for (let at = flat.indexOf(quote); at !== -1 && found.length < 50; at = flat.indexOf(quote, at + 1)) found.push(lineAt(at));
  if (!found.length) return `quote not found in ${check.file}`;
  if (!check.line) return found[0]!;
  const nearest = found.reduce((best, line) => (Math.abs(line - check.line!) < Math.abs(best - check.line!) ? line : best));
  // A quote found away from the cited line is still the source's text: the line it is on is reported instead.
  return nearest;
}
