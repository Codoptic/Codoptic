import { z } from 'zod';

/**
 * The pure part of "Fix": which findings are ticked, what the fixing run is told, and how its answer is read. No store, no
 * process, so the rules can be tested on their own. A finding is a claim the run checks against the code, never an order.
 */

export const FIX_STATUSES = ['fixed', 'not_fixed', 'already_fine'] as const;
export type FixStatus = (typeof FIX_STATUSES)[number];

export interface FixableFinding {
  title: string;
  problem: string;
  severity: 'high' | 'medium' | 'low';
  file: string;
  line: number;
  suggestion?: string;
  ruling: 'real' | 'dismissed' | 'unchecked';
  /** True when the person has unticked it, or it started unticked (a nit, or one the checker ruled out). */
  unticked?: boolean;
  fixStatus?: FixStatus;
  fixReason?: string;
}

/** What a finding starts as: ticked when the checker says it is real and it is not a nit. Anything else starts unticked. */
export function startsTicked(finding: Pick<FixableFinding, 'ruling' | 'severity'>): boolean {
  return finding.ruling === 'real' && finding.severity !== 'low';
}

/** The findings a fix run is asked to look at: ticked, real, and not already given an answer. Order is kept. */
export function ticketedIndexes(findings: readonly FixableFinding[]): number[] {
  return findings.flatMap((finding, index) => (finding.ruling === 'real' && !finding.unticked && !finding.fixStatus ? [index] : []));
}

/** The message sent to the fixing run. It names each finding by number so the answer can be matched back to it. */
export function buildFixPrompt(input: { reviewTitle: string; findings: Array<{ index: number } & FixableFinding> }): string {
  const list = input.findings.map((item, at) => {
    const lines = [`${at + 1}. [${item.severity}] ${item.title} (${item.file}:${item.line})`, `   Problem: ${item.problem}`];
    if (item.suggestion) lines.push(`   Suggested: ${item.suggestion}`);
    return lines.join('\n');
  });
  return [
    `Fix these findings from the review "${input.reviewTitle}" in this project.`,
    'Each finding was raised by a reviewer. It is a claim to check, not an order.',
    'For each one: open the file and read the code around the line; decide whether the problem is real in this code; if it is real, fix it with the smallest change that does; if it is not real, or changing it would be unsafe, leave the code alone and say why.',
    'Do not change anything beyond these findings unless the fix needs it. Then run the project\'s checks (tests, types, lint) and fix anything your change broke.',
    'Your final answer must start with one JSON block, with one entry per finding, numbered as below:',
    '```json',
    '{"results":[{"n":1,"status":"fixed","reason":"what you changed"}]}',
    '```',
    'status is "fixed" when you changed the code and it now holds, "already_fine" when the code was already correct, and "not_fixed" with the reason otherwise. Keep each reason to one sentence.',
    '',
    ...list,
  ].join('\n');
}

const ResultSchema = z.object({ n: z.number().int(), status: z.enum(FIX_STATUSES), reason: z.string().max(600).optional() });
const ResultsSchema = z.object({ results: z.array(z.unknown()) });

/**
 * Reads the answer of a fixing run into one result per finding it was given. A finding the answer does not mention gets
 * no result: the caller says so, rather than guessing that it was fixed.
 */
export function parseFixResults(answer: string, count: number): Map<number, { status: FixStatus; reason?: string }> {
  const out = new Map<number, { status: FixStatus; reason?: string }>();
  const fenced = /```json\s*([\s\S]*?)```/.exec(answer)?.[1];
  const at = answer.indexOf('{"results"');
  const candidates = [fenced, at >= 0 ? answer.slice(at) : undefined];
  for (const text of candidates) {
    if (!text) continue;
    let parsed: z.infer<typeof ResultsSchema> | undefined;
    for (let end = text.lastIndexOf('}'); end >= 0 && !parsed; end = text.lastIndexOf('}', end - 1)) {
      try {
        const safe = ResultsSchema.safeParse(JSON.parse(text.slice(0, end + 1)));
        if (safe.success) parsed = safe.data;
      } catch {
        // Not JSON up to this brace: try the one before.
      }
    }
    if (!parsed) continue;
    // Each entry is judged on its own: one malformed entry does not lose the others.
    for (const raw of parsed.results) {
      const entry = ResultSchema.safeParse(raw);
      if (!entry.success) continue;
      const { n, status, reason } = entry.data;
      if (n >= 1 && n <= count && !out.has(n - 1)) out.set(n - 1, { status, ...(reason ? { reason } : {}) });
    }
    break;
  }
  return out;
}
