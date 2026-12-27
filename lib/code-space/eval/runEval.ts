import type { ProviderSession } from '@/lib/agent/providers';
import { reviewShares, shareOut, type AskReviewer, type CheckedFinding } from '../runtime/codeReview';
import type { ReviewCase } from './cases';

/**
 * Scores what the product would show. A finding counts as shown only when the checker ruled it real, as in the app. A
 * shown finding within the tolerance of a not-yet-found fault finds it; any other shown finding is a false report.
 */
export interface CaseScore {
  id: string;
  faults: number;
  found: number;
  shown: number;
  falseReports: number;
  dismissed: number;
  unchecked: number;
}

export function scoreCase(reviewCase: Pick<ReviewCase, 'id' | 'faults' | 'tolerance'>, findings: CheckedFinding[]): CaseScore {
  const matched = new Set<number>();
  let shown = 0;
  let falseReports = 0;
  for (const finding of findings) {
    if (finding.ruling !== 'real') continue;
    shown += 1;
    const index = reviewCase.faults.findIndex((fault, at) => !matched.has(at) && fault.file === finding.file && Math.abs(fault.line - finding.line) <= reviewCase.tolerance);
    if (index === -1) falseReports += 1;
    else matched.add(index);
  }
  return {
    id: reviewCase.id,
    faults: reviewCase.faults.length,
    found: matched.size,
    shown,
    falseReports,
    dismissed: findings.filter((finding) => finding.ruling === 'dismissed').length,
    unchecked: findings.filter((finding) => finding.ruling === 'unchecked').length,
  };
}

export interface EvalRun {
  rule?: string;
  cases: CaseScore[];
  totals: { faults: number; found: number; shown: number; falseReports: number; precision: number | null; recall: number | null };
}

/** Runs the reviewers, and the checker, over every case, with the rule added to the reviewers' prompts when there is one. */
export async function runReviewEval(input: { cases: ReviewCase[]; session: ProviderSession; ask: AskReviewer; rule?: string }): Promise<EvalRun> {
  const cases: CaseScore[] = [];
  for (const reviewCase of input.cases) {
    // A reviewer call that throws must fail the run, not leave a case looking clean: the review itself keeps going past it.
    const failures: unknown[] = [];
    const ask: AskReviewer = async (call) => {
      try {
        return await input.ask(call);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    };
    const { shares } = shareOut(reviewCase.diffs);
    const findings = shares.length
      ? await reviewShares({ root: reviewCase.root, projectName: reviewCase.id, title: reviewCase.title, shares, session: input.session, signal: new AbortController().signal, ask, rule: input.rule })
      : [];
    if (failures.length) throw failures[0];
    cases.push(scoreCase(reviewCase, findings));
  }
  const sum = (key: 'faults' | 'found' | 'shown' | 'falseReports') => cases.reduce((total, item) => total + item[key], 0);
  const faults = sum('faults');
  const found = sum('found');
  const shown = sum('shown');
  return {
    rule: input.rule,
    cases,
    totals: { faults, found, shown, falseReports: sum('falseReports'), precision: shown ? found / shown : null, recall: faults ? found / faults : null },
  };
}

const percent = (value: number | null) => (value === null ? 'n/a' : `${Math.round(value * 100)}%`);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** One run as plain lines: each case, then the totals. */
export function formatRun(label: string, run: EvalRun): string {
  const lines = run.cases.map((item) => `  ${item.id}: found ${item.found} of ${plural(item.faults, 'fault')}, ${item.shown} shown, ${item.falseReports} false, ${item.dismissed} dismissed, ${item.unchecked} not checked`);
  const { totals } = run;
  return [`${label}:`, ...lines, `  total: precision ${percent(totals.precision)}, recall ${percent(totals.recall)}, ${plural(totals.falseReports, 'false report')}`].join('\n');
}

/** What the rule changed, in words a person can act on. A rule that adds false reports is said so plainly. */
export function formatComparison(before: EvalRun, after: EvalRun): string {
  const notes: string[] = [];
  const added = after.totals.falseReports - before.totals.falseReports;
  const found = after.totals.found - before.totals.found;
  if (found > 0) notes.push(`The rule finds ${found} more ${found === 1 ? 'fault' : 'faults'}.`);
  if (found < 0) notes.push(`The rule finds ${-found} fewer ${-found === 1 ? 'fault' : 'faults'}.`);
  if (added > 0) notes.push(`The rule adds ${plural(added, 'false report')}.`);
  if (added < 0) notes.push(`The rule removes ${plural(-added, 'false report')}.`);
  if (!notes.length) notes.push('The rule changes neither the faults found nor the false reports.');
  return notes.join(' ');
}
