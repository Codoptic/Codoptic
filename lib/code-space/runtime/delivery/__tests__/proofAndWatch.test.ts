import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkLine, PROOF_END, PROOF_START, proofSection, withProof } from '../proof';
import { diagnoseMain, chooseRepair, type MainRun } from '../watchMain';
import { closeBreakIfFixed, lookAtPullRequest, startRepair, watchMainOnce, type MainDeps } from '../watch';
import { listLedger, updateLedger, type LedgerEntry } from '../ledger';

let stateDir: string;
let projectRoot: string;
beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'deliv-watch-state-'));
  projectRoot = await mkdtemp(path.join(os.tmpdir(), 'deliv-watch-project-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await Promise.all([stateDir, projectRoot].map((dir) => rm(dir, { recursive: true, force: true })));
});

const base = { asked: 'Add a search box', changed: ['src/search.ts'], notChecked: [] as string[], pictures: { kind: 'none' as const } };

describe('proof on the pull request', () => {
  it('shows a failed check as failed and a passing one as passed', () => {
    const section = proofSection({ ...base, checks: [{ command: 'npm test', result: 'passed' }, { command: 'npm run lint', result: 'failed' }] });
    expect(section).toContain('- npm test: passed');
    expect(section).toContain('- npm run lint: FAILED');
  });

  it('a check that ran before the last change is not shown as passed', () => {
    const line = checkLine({ command: 'npm test', result: 'ran_before_last_change' });
    expect(line).toContain('ran before the last change');
    expect(line).not.toContain('passed');
  });

  it('says when no check ran, and never claims one passed', () => {
    const section = proofSection({ ...base, checks: [] });
    expect(section).toContain('No check ran. Treat this change as unverified.');
  });

  it('keeps backticks and tags out of the text it puts in a description', () => {
    const section = proofSection({ ...base, asked: 'Fix `rm -rf` <script>', checks: [] });
    expect(section).not.toContain('<script>');
    expect(section).not.toContain('`rm');
  });

  it('replaces its own block when the description is written again, and keeps the rest', () => {
    const first = withProof('Closes #5\n\nHand-written note.', proofSection({ ...base, checks: [] }));
    const second = withProof(first, proofSection({ ...base, checks: [{ command: 'npm test', result: 'passed' }] }));
    expect(second.match(new RegExp(PROOF_START, 'g'))).toHaveLength(1);
    expect(second).toContain('Hand-written note.');
    expect(second).toContain('npm test: passed');
    expect(second.indexOf(PROOF_END)).toBeGreaterThan(second.indexOf(PROOF_START));
  });

  it('shows pushed pictures as images and a failed push as failed', () => {
    const pushed = proofSection({ ...base, checks: [], pictures: { kind: 'pushed', urls: ['https://github.com/a/b/blob/codoptic-proof/pr-1/x.png?raw=true'] } });
    expect(pushed).toContain('![screenshot 1](https://github.com/a/b/blob/codoptic-proof/pr-1/x.png?raw=true)');
    expect(proofSection({ ...base, checks: [], pictures: { kind: 'failed', why: 'the push was refused' } })).toContain('could not be pushed: the push was refused');
  });
});

const run = (name: string, sha: string, conclusion: string, t: number): MainRun => ({ runId: `${name}-${sha}-${t}`, name, sha, conclusion, createdAt: t });

describe('the checks on main after a merge', () => {
  const commits = ['M3', 'M2', 'M1', 'M0'];

  it('a check that passed and now fails is broken, with the commits to look at', () => {
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M2', 'failure', 3), run('test', 'M3', 'failure', 4)];
    expect(diagnoseMain(runs, commits)).toEqual([{ state: 'broken', check: 'test', lastGoodSha: 'M1', firstBadSha: 'M2', candidates: ['M3', 'M2'] }]);
  });

  it('a check that was already failing before the merge is not blamed on it', () => {
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'failure', 2), run('test', 'M2', 'failure', 3)];
    expect(diagnoseMain(runs, ['M2', 'M1', 'M0'], 'M1')).toEqual([{ state: 'pre_existing', check: 'test', since: 'M1', note: '"test" was already failing before this merge.' }]);
  });

  it('a check that passed and failed on the same commit is flaky, and nothing else is done', () => {
    const found = diagnoseMain([run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M1', 'failure', 3)], ['M1', 'M0']);
    expect(found[0]).toMatchObject({ state: 'flaky', check: 'test' });
    expect(found.some((item) => item.state === 'broken')).toBe(false);
  });

  it('chooses a revert only for this merge when it touched few files; otherwise a fix', () => {
    expect(chooseRepair({ culpritIsOurMerge: true, changedFiles: 3 })).toBe('revert');
    expect(chooseRepair({ culpritIsOurMerge: true, changedFiles: 40 })).toBe('fix');
    expect(chooseRepair({ culpritIsOurMerge: false, changedFiles: 1 })).toBe('fix');
  });
});

function mainDeps(now: { t: number }, runs: MainRun[], commits: string[], starts: Array<{ prompt: string; cwd: string }>, tells: string[]): MainDeps {
  let copies = 0;
  return {
    now: () => now.t,
    copy: async () => {
      copies += 1;
      return { ok: true, path: `${projectRoot}/copy-${copies}`, branch: `codoptic/run-${copies}`, base: 'b' };
    },
    startAgent: async (input) => {
      starts.push({ prompt: input.prompt, cwd: input.projectRoot });
      return { ok: true, runId: `repair-${starts.length}` };
    },
    runStatus: async () => null,
    evidence: async () => ({ checks: [], screenshots: [], visibility: 'PRIVATE' }),
    publish: async () => ({ ok: false, why: 'not used' }),
    pushPictures: async () => ({ ok: false, why: 'not used' }),
    editBody: async () => ({ ok: true }),
    watchPullRequest: async () => undefined,
    tell: async (_runId, text) => {
      tells.push(text);
    },
    changedFiles: async () => [],
    pullState: async () => ({ ok: true, value: { state: 'MERGED', mergedSha: 'M1', parentSha: 'M0' } }),
    mainView: async () => ({ ok: true, runs, commits }),
    filesIn: async () => 2,
  };
}

const merged = (over: Partial<LedgerEntry> = {}): LedgerEntry => ({ key: 'issue#5:2', issue: 5, title: 't', url: 'u', state: 'merged', reason: '', startedAt: 1, updatedAt: 1, prUrl: 'https://github.com/acme/app/pull/9', mergedSha: 'M1', parentSha: 'M0', watchUntil: 10_000_000, runId: 'run-1', ...over });

describe('watching main', () => {
  it('a pull request that merged moves to merged and its watch starts', async () => {
    const now = { t: 1_000 };
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => merged({ state: 'pr_open', watchUntil: undefined, mergedSha: undefined, parentSha: undefined }));
    const next = await lookAtPullRequest(projectRoot, entry, mainDeps(now, [], [], [], []), true);
    expect(next).toMatchObject({ state: 'merged', mergedSha: 'M1', parentSha: 'M0' });
    expect(next.watchUntil).toBeGreaterThan(now.t);
  });

  it('a check already failing before the merge starts no repair and is noted on the item', async () => {
    const now = { t: 5_000 };
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'failure', 2), run('test', 'M2', 'failure', 3)];
    const starts: Array<{ prompt: string; cwd: string }> = [];
    const tells: string[] = [];
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => merged({ parentSha: 'M1' }));
    const next = await watchMainOnce(projectRoot, 'app', entry, mainDeps(now, runs, ['M2', 'M1', 'M0'], starts, tells));
    expect(starts).toEqual([]);
    expect(tells).toEqual([]);
    expect(next.reason).toContain('already failing before this merge');
  });

  it('a break from this merge starts one repair and tells once, however many looks follow', async () => {
    const now = { t: 5_000 };
    // M0 passed, then our merge M1 broke the check: M1 is the only commit between them.
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'failure', 2)];
    const starts: Array<{ prompt: string; cwd: string }> = [];
    const tells: string[] = [];
    const deps = mainDeps(now, runs, ['M1', 'M0'], starts, tells);
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => merged({ mergedSha: 'M1' }));
    await watchMainOnce(projectRoot, 'app', entry, deps);
    await watchMainOnce(projectRoot, 'app', entry, deps);
    await watchMainOnce(projectRoot, 'app', entry, deps);
    expect(starts).toHaveLength(1);
    expect(starts[0]!.prompt).toContain('Do not push');
    expect(tells).toHaveLength(1);
    const repairs = (await listLedger(projectRoot)).filter((item) => item.kind === 'repair');
    expect(repairs).toHaveLength(1);
    expect(repairs[0]).toMatchObject({ state: 'working', culpritOurs: true, brokenFirstBad: 'M1' });
  });

  it('a break that could be several commits, this merge among them, starts nothing and says how many; a fix can be started, never a revert', async () => {
    const now = { t: 5_000 };
    // M1 (ours) and M2 both sit between the last good commit M0 and the failure: the merge is not known to be the cause.
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'failure', 2), run('test', 'M2', 'failure', 3)];
    const starts: Array<{ prompt: string; cwd: string }> = [];
    const tells: string[] = [];
    const deps = mainDeps(now, runs, ['M2', 'M1', 'M0'], starts, tells);
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => merged({ mergedSha: 'M1' }));
    await watchMainOnce(projectRoot, 'app', entry, deps);
    expect(starts).toEqual([]);
    expect(tells).toHaveLength(1);
    expect(tells[0]).toContain('could be one of 2 commits');
    expect(tells[0]).toContain('this merge is one of them');
    expect(tells[0]).not.toContain('Codoptic started');
    const brk = (await listLedger(projectRoot)).find((item) => item.kind === 'break');
    expect(brk).toMatchObject({ state: 'broken', culpritOurs: false, brokenFirstBad: 'M1' });
    expect(brk!.reason).toContain('2 commits');
    expect((await listLedger(projectRoot)).filter((item) => item.kind === 'repair')).toEqual([]);
  });

  it('a break from someone else’s commit starts nothing, records one waiting item, and a button can start a fix', async () => {
    const now = { t: 5_000 };
    // The merge M1 passed; a later commit M2 (not ours) broke the check.
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M2', 'failure', 3)];
    const starts: Array<{ prompt: string; cwd: string }> = [];
    const tells: string[] = [];
    const deps = mainDeps(now, runs, ['M2', 'M1', 'M0'], starts, tells);
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => merged({ mergedSha: 'M1', parentSha: 'M0' }));
    await watchMainOnce(projectRoot, 'app', entry, deps);
    await watchMainOnce(projectRoot, 'app', entry, deps);
    expect(starts).toEqual([]);
    expect(tells).toHaveLength(1);
    const brk = (await listLedger(projectRoot)).find((item) => item.kind === 'break');
    expect(brk).toMatchObject({ state: 'broken', culpritOurs: false, brokenFirstBad: 'M2' });
    // The person presses the button: one fix starts, a second press is refused.
    const first = await startRepair(projectRoot, 'app', { check: 'test', lastGood: 'M1', firstBad: 'M2', issue: 5, url: 'u', kind: 'fix', culpritOurs: false }, deps);
    const second = await startRepair(projectRoot, 'app', { check: 'test', lastGood: 'M1', firstBad: 'M2', issue: 5, url: 'u', kind: 'fix', culpritOurs: false }, deps);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(starts).toHaveLength(1);
  });

  it('a break closes once the check passes again on a later default-branch commit, and the ledger records it', async () => {
    const now = { t: 5_000 };
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M2', 'failure', 3)];
    const deps = mainDeps(now, runs, ['M2', 'M1', 'M0'], [], []);
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => merged({ mergedSha: 'M1', parentSha: 'M0' }));
    await watchMainOnce(projectRoot, 'app', entry, deps);
    const brk = (await listLedger(projectRoot)).find((item) => item.kind === 'break')!;
    // Still failing on the newest commit: the break stays open.
    const stillBad = await closeBreakIfFixed(projectRoot, brk, mainDeps(now, [...runs, run('test', 'M3', 'failure', 4)], ['M3', 'M2', 'M1', 'M0'], [], []));
    expect(stillBad.state).toBe('broken');
    // Passes again on M3, a later commit: closed, and the ledger says so.
    const fixed = await closeBreakIfFixed(projectRoot, brk, mainDeps(now, [...runs, run('test', 'M3', 'success', 4)], ['M3', 'M2', 'M1', 'M0'], [], []));
    expect(fixed).toMatchObject({ state: 'closed' });
    expect(fixed.reason).toContain('passes again on M3');
    expect((await listLedger(projectRoot)).find((item) => item.key === brk.key)).toMatchObject({ state: 'closed' });
  });

  it('a failed repair can be started again from the page, and not otherwise', async () => {
    const now = { t: 5_000 };
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M2', 'failure', 3)];
    const starts: Array<{ prompt: string; cwd: string }> = [];
    const deps = mainDeps(now, runs, ['M2', 'M1', 'M0'], starts, []);
    const input = { check: 'test', lastGood: 'M1', firstBad: 'M2', issue: 5, url: 'u', kind: 'fix' as const, culpritOurs: false };
    const failedCopy = { ...deps, copy: async () => ({ ok: false as const, why: 'the copy could not be made' }) };
    const failed = await startRepair(projectRoot, 'app', input, failedCopy);
    expect(failed).toMatchObject({ state: 'failed' });
    expect(await startRepair(projectRoot, 'app', input, deps)).toBeNull();
    const again = await startRepair(projectRoot, 'app', { ...input, retryFailed: true }, deps);
    expect(again).toMatchObject({ state: 'working' });
    expect(starts).toHaveLength(1);
  });

  it('a watch with no failure ends healthy once its time is up', async () => {
    const now = { t: 20_000_000 };
    const next = await watchMainOnce(projectRoot, 'app', merged({ watchUntil: 10_000_000 }), mainDeps(now, [run('test', 'M0', 'success', 1)], ['M0'], [], []));
    expect(next.state).toBe('healthy');
  });
});
