import { blockedByMode } from '../tools/modePolicy';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadReview, resolveReviewTarget, shareOut, startReview, stopReview, type AskReviewer } from '../codeReview';
import type { CodeAgentContext } from '../tools/context';
import { reportFindings, ruleOnFindings } from '../tools/reviewTools';

let dir: string;
let repo: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
const session = { id: 'openai' as const, model: 'm', apiKey: 'sk-secret-value' };

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'review-')));
  repo = path.join(dir, 'repo');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  await writeFile(path.join(repo, 'a.js'), 'export const half = (n) => n / 2;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});
afterEach(async () => {
  process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function featureBranch() {
  git('checkout', '-q', '-b', 'feature');
  await writeFile(path.join(repo, 'a.js'), 'export const half = (n) => n / 0;\n');
  git('commit', '-q', '-am', 'break it');
  git('checkout', '-q', 'main');
}
const finding = (line: number, title: string) => ({ title, problem: 'Any input gives Infinity.', severity: 'high' as const, file: 'a.js', line });

describe('what is reviewed', () => {
  it('takes uncommitted work with new files, and leaves the staging area as it was', async () => {
    await writeFile(path.join(repo, 'a.js'), 'export const half = 1;\n');
    await writeFile(path.join(repo, 'new file é.js'), 'x\n');
    const before = git('status', '--porcelain');
    const target = resolveReviewTarget(repo, { kind: 'uncommitted' });
    expect(target.diffs.map((item) => item.file)).toEqual(['a.js', 'new file é.js']);
    expect(target.diffs[1]!.diff).toContain('+x');
    expect(git('status', '--porcelain')).toBe(before);
  });

  it('compares a branch with where it left the main branch, and refuses one that does not exist or looks like an option', async () => {
    await featureBranch();
    await writeFile(path.join(repo, 'later.js'), 'y\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'main moved on');
    expect(resolveReviewTarget(repo, { kind: 'branch', branch: 'feature' }).diffs.map((item) => item.file)).toEqual(['a.js']);
    expect(() => resolveReviewTarget(repo, { kind: 'branch', branch: 'nope' })).toThrow(/no branch "nope"/);
    expect(() => resolveReviewTarget(repo, { kind: 'branch', branch: '--output=x' })).toThrow(/no branch/);
  });

  it('compares a stacked branch with the branch it sits on, so only its own files show', async () => {
    await featureBranch();
    git('checkout', '-q', '-b', 'stacked', 'feature');
    await writeFile(path.join(repo, 'b.js'), 'x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'stack');
    git('checkout', '-q', 'main');
    expect(resolveReviewTarget(repo, { kind: 'branch', branch: 'stacked', base: 'feature' }).diffs.map((item) => item.file)).toEqual(['b.js']);
    expect(resolveReviewTarget(repo, { kind: 'branch', branch: 'stacked' }).diffs.map((item) => item.file).sort()).toEqual(['a.js', 'b.js']);
  });


  it('names the files that are too large instead of leaving them out silently', () => {
    const { shares, left } = shareOut([{ file: 'small', diff: 'x' }, { file: 'huge', diff: 'x'.repeat(100_000) }]);
    expect(shares.flat().map((item) => item.file)).toEqual(['small']);
    expect(left).toEqual(['huge']);
  });
});

describe('a review', () => {
  it('has the change read at its own commit, joins repeats, and keeps the checker\'s ruling on each finding', async () => {
    await featureBranch();
    const seen: string[] = [];
    const ask: AskReviewer = async ({ root, task, tool }) => {
      const turn = seen.push(tool.name);
      expect(await readFile(path.join(root, 'a.js'), 'utf8')).toContain('n / 0');
      if (tool.name === 'report_findings') return { findings: turn === 1 ? [finding(1, 'Divides by zero')] : turn === 2 ? [finding(1, 'Same place'), finding(2, 'Imagined')] : [] };
      // Two different problems on one line are two findings now: only the same problem (same line, same title) is joined.
      expect(task).toMatch(/Finding 1 \(a\.js:1\)[\s\S]*Finding 2 \(a\.js:1\)[\s\S]*Finding 3 \(a\.js:2\)/);
      return { rulings: [{ finding: 1, real: true, reason: 'n / 0' }, { finding: 2, real: false, reason: 'Not the same problem.' }, { finding: 3, real: false, reason: 'no line 2' }, { finding: 9, real: true, reason: 'not mine' }] };
    };
    const { review, finished } = await startReview({ projectRoot: repo, projectName: 'p', source: { kind: 'branch', branch: 'feature' }, session }, ask);
    await finished;
    const result = (await loadReview(review.id))!;
    expect(result).toMatchObject({ state: 'done', reviewers: { asked: 3, answered: 3 } });
    expect(result.findings.map((item) => [item.line, item.title, item.ruling])).toEqual([[1, 'Divides by zero', 'real'], [1, 'Same place', 'dismissed'], [2, 'Imagined', 'dismissed']]);
    expect(git('worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(await readFile(path.join(repo, 'a.js'), 'utf8')).toContain('n / 2');
    expect(JSON.stringify(result)).not.toContain('sk-secret-value');
  });

  it('lists findings in the order of the reviewers, whoever answers first', async () => {
    await featureBranch();
    let turn = 0;
    const ask: AskReviewer = async ({ tool }) => {
      if (tool.name !== 'report_findings') return { rulings: [] };
      const mine = (turn += 1);
      await new Promise((resolve) => setTimeout(resolve, 90 - mine * 30));
      return { findings: [finding(mine, `From reviewer ${mine}`)] };
    };
    const { review, finished } = await startReview({ projectRoot: repo, projectName: 'p', source: { kind: 'branch', branch: 'feature' }, session }, ask);
    await finished;
    expect((await loadReview(review.id))!.findings.map((item) => item.title)).toEqual(['From reviewer 1', 'From reviewer 2', 'From reviewer 3']);
  });

  it('is a failure, not a clean result, when no reviewer answers; and says how many did', async () => {
    await featureBranch();
    const start = (ask: AskReviewer) => startReview({ projectRoot: repo, projectName: 'p', source: { kind: 'branch', branch: 'feature' }, session }, ask);
    const none = await start(async () => { throw new Error('every key is rate limited'); });
    await none.finished;
    expect(await loadReview(none.review.id)).toMatchObject({ state: 'failed', error: 'every key is rate limited' });
    let count = 0;
    const some = await start(async () => { count += 1; if (count > 1) throw new Error('x'); return { findings: [] }; });
    await some.finished;
    expect(await loadReview(some.review.id)).toMatchObject({ state: 'done', reviewers: { asked: 3, answered: 1 }, findings: [] });
  });

  it('asks only the safety reviewer when the review is a security review', async () => {
    await featureBranch();
    const briefs: string[] = [];
    const ask: AskReviewer = async ({ system, tool }) => {
      if (tool.name === 'report_findings') briefs.push(system);
      return tool.name === 'report_findings' ? { findings: [] } : { rulings: [] };
    };
    const { review, finished } = await startReview({ projectRoot: repo, projectName: 'p', source: { kind: 'branch', branch: 'feature' }, session, focus: 'security' }, ask);
    await finished;
    expect(review.title).toMatch(/^Security review:/);
    expect((await loadReview(review.id))!.reviewers.asked).toBe(1);
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toMatch(/Harm:/);
  });

  it('stops when asked, and refuses when nothing changed', async () => {
    await expect(startReview({ projectRoot: repo, projectName: 'p', source: { kind: 'uncommitted' }, session })).rejects.toThrow(/nothing to review/);
    await featureBranch();
    const { review, finished } = await startReview({ projectRoot: repo, projectName: 'p', source: { kind: 'branch', branch: 'feature' }, session }, ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })));
    setTimeout(() => stopReview(review.id), 50);
    await finished;
    expect((await loadReview(review.id))!.state).toBe('stopped');
  });
});

describe('the reviewers\' tools', () => {
  const ctx = () => ({ root: repo, review: {} }) as unknown as CodeAgentContext;
  const call = (name: string, input: Record<string, unknown>) => ({ id: 'c', name, input });

  it('take a finding only when the code it quotes is in the file', async () => {
    const target = ctx();
    const good = { title: 'T', problem: 'P', severity: 'high', file: 'a.js', line: 7, quote: 'export const half = (n) => n / 2;' };
    const refused = await reportFindings(call('report_findings', { findings: [good, { ...good, quote: 'export const other = 12345;' }, { ...good, file: '../../etc/passwd' }] }), target);
    expect(refused).toMatchObject({ isError: true });
    expect(refused.content).toMatch(/finding 2: quote not found[\s\S]*finding 3: .*outside the project/);
    expect(target.review!.findings).toBeUndefined();
    await reportFindings(call('report_findings', { findings: [good] }), target);
    expect(target.review!.findings).toMatchObject([{ file: 'a.js', line: 1 }]);
    await reportFindings(call('report_findings', { findings: [] }), target);
    expect(target.review!.findings).toEqual([]);
  });

  it('take a ruling only as true or false', () => {
    const target = ctx();
    expect(ruleOnFindings(call('rule_on_findings', { rulings: [{ finding: 1, real: 'perhaps' }] }), target).isError).toBe(true);
    ruleOnFindings(call('rule_on_findings', { rulings: [{ finding: 1, real: false, reason: 'r' }] }), target);
    expect(target.review!.rulings).toEqual([{ finding: 1, real: false, reason: 'r' }]);
  });
});

describe("a reviewer's answer tools", () => {
  it('are not refused by the read-only mode a reviewer runs in', () => {
    // A live review once failed with no answers at all: every report_findings call was refused as an Ask mode tool.
    expect(blockedByMode('report_findings', 'ask', true)).toBeNull();
    expect(blockedByMode('rule_on_findings', 'ask', true)).toBeNull();
    expect(blockedByMode('edit_file', 'ask', true)).toContain('Ask mode');
    expect(blockedByMode('report_findings', 'ask')).toContain('Ask mode');
  });
});
