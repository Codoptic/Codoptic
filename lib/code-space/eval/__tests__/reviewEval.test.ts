import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderSession } from '@/lib/agent/providers';
import type { AskReviewer } from '../../runtime/codeReview';
import type { ReviewReport } from '../../runtime/tools/context';
import { loadReviewCases } from '../cases';
import { formatComparison, runReviewEval, scoreCase } from '../runEval';
import { recordingAsk, replayAsk } from '../recordings';
import { runReviewEvalCli } from '../cli';

const RULE = 'Flag any division that has no zero check.';
const session = {} as ProviderSession;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'review-eval-'));
  await writeCase('half', {
    title: 'Halve a number',
    diffs: [{ file: 'a.js', diff: '+export const half = (n, d) => n / d;' }],
    faults: [{ file: 'a.js', line: 1, note: 'division by zero' }],
  });
  await writeCase('sum', { title: 'Add numbers', diffs: [{ file: 'b.js', diff: '+export const sum = (a, b) => a + b;' }], faults: [] });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeCase(id: string, body: unknown): Promise<void> {
  await mkdir(path.join(dir, 'cases', id), { recursive: true });
  await writeFile(path.join(dir, 'cases', id, 'case.json'), JSON.stringify(body));
}

/** A reviewer that reports the division fault only when the rule is in its prompt, and a style point on the other case. */
const fake: AskReviewer = async ({ tool, system, task }) => {
  if (tool.name === 'rule_on_findings') {
    const ids = [...task.matchAll(/^Finding (\d+) /gm)].map((match) => Number(match[1]));
    return { rulings: ids.map((finding) => ({ finding, real: true, reason: 'checked' })) } satisfies ReviewReport;
  }
  if (task.includes('a.js')) {
    if (!system.includes(RULE)) return { findings: [] } satisfies ReviewReport;
    return { findings: [{ title: 'Division by zero', problem: 'Zero gives Infinity.', severity: 'high', file: 'a.js', line: 1 }] } satisfies ReviewReport;
  }
  if (system.includes(RULE)) return { findings: [{ title: 'Naming', problem: 'Rename it.', severity: 'low', file: 'b.js', line: 1 }] } satisfies ReviewReport;
  return { findings: [] } satisfies ReviewReport;
};

describe('review cases folder', () => {
  it('loads each case folder in name order, with the default tolerance of two lines', async () => {
    const cases = await loadReviewCases(path.join(dir, 'cases'));
    expect(cases.map((item) => item.id)).toEqual(['half', 'sum']);
    expect(cases[0]).toMatchObject({ title: 'Halve a number', tolerance: 2 });
    expect(cases[0]!.faults).toHaveLength(1);
  });

  it('refuses a case that does not match the layout, and names the file', async () => {
    await writeCase('broken', { title: 'No diffs' });
    await expect(loadReviewCases(path.join(dir, 'cases'))).rejects.toThrow(/broken[\\/]case\.json/);
  });
});

describe('scoring one case', () => {
  const faults = [{ file: 'a.js', line: 10, note: 'off by one' }];
  const finding = (file: string, line: number, ruling: 'real' | 'dismissed' | 'unchecked') => ({ title: 't', problem: 'p', severity: 'high' as const, file, line, ruling });

  it('counts a fault as found when a shown finding is within the tolerance, and a shown finding elsewhere as false', () => {
    const score = scoreCase({ id: 'x', faults, tolerance: 2 } as never, [finding('a.js', 11, 'real'), finding('c.js', 3, 'real'), finding('a.js', 10, 'dismissed')]);
    expect(score).toMatchObject({ faults: 1, found: 1, shown: 2, falseReports: 1, dismissed: 1 });
  });

  it('does not count a finding the checker dismissed as shown, or a fault twice', () => {
    const score = scoreCase({ id: 'x', faults, tolerance: 2 } as never, [finding('a.js', 10, 'real'), finding('a.js', 11, 'real')]);
    expect(score).toMatchObject({ found: 1, shown: 2, falseReports: 1 });
  });
});

describe('before and after a review rule', () => {
  it('shows the rule finds the fault and adds a false report, with precision and recall for each run', async () => {
    const cases = await loadReviewCases(path.join(dir, 'cases'));
    const before = await runReviewEval({ cases, session, ask: fake });
    const after = await runReviewEval({ cases, session, ask: fake, rule: RULE });
    expect(before.totals).toMatchObject({ faults: 1, found: 0, falseReports: 0, recall: 0, precision: null });
    expect(after.totals).toMatchObject({ faults: 1, found: 1, falseReports: 1, recall: 1, precision: 0.5 });
    expect(formatComparison(before, after)).toContain('The rule adds 1 false report');
  });

  it('replays recorded reviewer answers to the same numbers, and refuses a call it has no recording for', async () => {
    const cases = await loadReviewCases(path.join(dir, 'cases'));
    const file = path.join(dir, 'recordings.json');
    await runReviewEval({ cases, session, ask: recordingAsk(fake, file), rule: RULE });
    const replayed = await runReviewEval({ cases, session, ask: replayAsk(file), rule: RULE });
    expect(replayed.totals).toMatchObject({ found: 1, falseReports: 1 });
    await expect(runReviewEval({ cases, session, ask: replayAsk(file), rule: 'A different rule.' })).rejects.toThrow(/No recording/);
  });
});

describe('the command', () => {
  it('prints the before and after numbers from a recording, and exits 0', async () => {
    const cases = await loadReviewCases(path.join(dir, 'cases'));
    const file = path.join(dir, 'recordings.json');
    // The command replays both runs, so the recording holds the calls of both.
    const recording = recordingAsk(fake, file);
    await runReviewEval({ cases, session, ask: recording });
    await runReviewEval({ cases, session, ask: recording, rule: RULE });
    const rulePath = path.join(dir, 'rule.txt');
    await writeFile(rulePath, `${RULE}\n`);
    const result = await runReviewEvalCli([path.join(dir, 'cases'), '--replay', file, '--rule', rulePath]);
    expect(result.code).toBe(0);
    expect(result.output).toContain('before');
    expect(result.output).toContain('after');
    expect(result.output).toContain('The rule adds 1 false report');
  });

  it('exits 2 with usage when the replay file is missing, and 1 when a call has no recording', async () => {
    expect((await runReviewEvalCli([path.join(dir, 'cases')])).code).toBe(2);
    const file = path.join(dir, 'empty.json');
    await writeFile(file, '{}');
    const result = await runReviewEvalCli([path.join(dir, 'cases'), '--replay', file]);
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/No recording/);
  });
});
