import { describe, expect, it } from 'vitest';
import { checkLine, PROOF_END, PROOF_START, proofSection, withProof } from '../proof';
import { pictureSpot } from '../pictures';
import { diagnoseMain, chooseRepair, type MainRun } from '../watchMain';
import { lookAtPullRequest, watchMainOnce, type MainDeps } from '../watch';
import { updateLedger, type LedgerEntry } from '../ledger';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';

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
  it('shows a failed check as failed and a passing one as passed, from recorded results', () => {
    const section = proofSection({ ...base, checks: [{ command: 'npm test', exitCode: 0 }, { command: 'npm run lint', exitCode: 1 }] });
    expect(section).toContain('- npm test: passed (exit 0)');
    expect(section).toContain('- npm run lint: failed (exit 1)');
  });

  it('says when no check ran, and never claims one passed', () => {
    const section = proofSection({ ...base, checks: [] });
    expect(section).toContain('No check ran. Treat this change as unverified.');
    expect(section).not.toContain('passed (exit 0)');
  });

  it('calls a passing run with no tests a non-proof, and an unfinished check unfinished', () => {
    expect(checkLine({ command: 'npm test', exitCode: 0, noTests: true })).toContain('proves nothing');
    expect(checkLine({ command: 'npm test', exitCode: null })).toContain('did not finish');
  });

  it('keeps backticks and tags out of the text it puts in a description', () => {
    const section = proofSection({ ...base, asked: 'Fix `rm -rf` <script>', checks: [] });
    expect(section).not.toContain('<script>');
    expect(section).not.toContain('`rm');
  });

  it('replaces its own block when the description is written again, and keeps the rest', () => {
    const first = withProof('Closes #5\n\nHand-written note.', proofSection({ ...base, checks: [] }));
    const second = withProof(first, proofSection({ ...base, checks: [{ command: 'npm test', exitCode: 0 }] }));
    expect(second.match(new RegExp(PROOF_START, 'g'))).toHaveLength(1);
    expect(second).toContain('Hand-written note.');
    expect(second).toContain('npm test: passed');
    expect(second).not.toContain('No check ran');
    expect(second.indexOf(PROOF_END)).toBeGreaterThan(second.indexOf(PROOF_START));
  });

  it('withholds pictures on a public repository and lists them on a private one', () => {
    expect(pictureSpot({ visibility: 'PUBLIC', screenshots: ['/a.png'] })).toEqual({ kind: 'withheld', count: 1 });
    expect(pictureSpot({ visibility: 'PRIVATE', screenshots: ['/a.png'] })).toEqual({ kind: 'listed', paths: ['/a.png'] });
    expect(pictureSpot({ visibility: 'PRIVATE', screenshots: [] })).toEqual({ kind: 'none' });
    expect(proofSection({ ...base, checks: [], pictures: { kind: 'withheld', count: 2 } })).toContain('withheld');
  });
});

const run = (name: string, sha: string, conclusion: string, t: number): MainRun => ({ runId: `${name}-${sha}-${t}`, name, sha, conclusion, createdAt: t });

describe('the checks on main after a merge', () => {
  const commits = ['M3', 'M2', 'M1', 'M0']; // newest first; M1 is the merge

  it('a check that passed and now fails is broken, with the commits to look at', () => {
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M2', 'failure', 3), run('test', 'M3', 'failure', 4)];
    const found = diagnoseMain(runs, commits);
    // M1 is the nearest older commit that passed, so the break is between M1 and M3.
    expect(found).toEqual([{ state: 'broken', check: 'test', lastGoodSha: 'M1', firstBadSha: 'M2', candidates: ['M3', 'M2'] }]);
  });

  it('a check that was already failing before the merge is not blamed on it', () => {
    // The merge M2 was built on M1, which already failed; M2 then fails too.
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'failure', 2), run('test', 'M2', 'failure', 3)];
    const found = diagnoseMain(runs, ['M2', 'M1', 'M0'], 'M1');
    expect(found).toEqual([{ state: 'pre_existing', check: 'test', since: 'M1', note: '"test" was already failing before this merge.' }]);
  });

  it('a check that passed and failed on the same commit is flaky, and nothing else is done', () => {
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M1', 'failure', 3)];
    const found = diagnoseMain(runs, ['M1', 'M0']);
    expect(found[0]).toMatchObject({ state: 'flaky', check: 'test' });
    expect(found.some((item) => item.state === 'broken')).toBe(false);
  });

  it('a check that never passed in the list is not blamed', () => {
    const found = diagnoseMain([run('lint', 'M0', 'failure', 1)], ['M0', 'M1']);
    expect(found[0]).toMatchObject({ state: 'unknown' });
  });

  it('chooses a revert only for this merge when it touched few files; otherwise a fix', () => {
    expect(chooseRepair({ culpritIsOurMerge: true, changedFiles: 3 })).toBe('revert');
    expect(chooseRepair({ culpritIsOurMerge: true, changedFiles: 40 })).toBe('fix');
    expect(chooseRepair({ culpritIsOurMerge: false, changedFiles: 1 })).toBe('fix');
  });
});

function mainDeps(now: { t: number }, runs: MainRun[], commits: string[], starts: string[], tells: string[]): MainDeps {
  return {
    now: () => now.t,
    copy: () => ({ ok: true, path: projectRoot, branch: 'codoptic/run-y', base: 'b' }),
    startAgent: async (input) => {
      starts.push(input.prompt);
      return { ok: true, runId: 'repair-1' };
    },
    runStatus: async () => null,
    evidence: async () => ({ checks: [], screenshots: [], visibility: 'PRIVATE' }),
    publish: async () => ({ ok: false, why: 'not used' }),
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
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => ({ ...merged({ state: 'pr_open', watchUntil: undefined, mergedSha: undefined, parentSha: undefined }) }));
    const next = await lookAtPullRequest(projectRoot, entry, mainDeps(now, [], [], [], []), true);
    expect(next).toMatchObject({ state: 'merged', mergedSha: 'M1', parentSha: 'M0' });
    expect(next.watchUntil).toBeGreaterThan(now.t);
  });

  it('a check already failing before the merge starts no repair and is noted on the item', async () => {
    const now = { t: 5_000 };
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'failure', 2), run('test', 'M2', 'failure', 3)];
    const starts: string[] = [];
    const tells: string[] = [];
    const entry = await updateLedger(projectRoot, 'issue#5:2', () => merged({ parentSha: 'M1' }));
    const next = await watchMainOnce(projectRoot, 'app', entry, mainDeps(now, runs, ['M2', 'M1', 'M0'], starts, tells));
    expect(starts).toEqual([]);
    expect(tells).toEqual([]);
    expect(next.state).toBe('merged');
    expect(next.reason).toContain('already failing before this merge');
  });

  it('a broken main starts one repair in a copy, tells the person once, and does not merge or deploy', async () => {
    const now = { t: 5_000 };
    const runs = [run('test', 'M0', 'success', 1), run('test', 'M1', 'success', 2), run('test', 'M2', 'failure', 3)];
    const starts: string[] = [];
    const tells: string[] = [];
    const deps = mainDeps(now, runs, ['M2', 'M1', 'M0'], starts, tells);
    const first = await watchMainOnce(projectRoot, 'app', merged({ mergedSha: 'M1' }), deps);
    expect(first.state).toBe('broken');
    expect(starts).toHaveLength(1);
    expect(starts[0]).toContain('Do not push');
    expect(tells).toHaveLength(1);
    // The same commit is not acted on again.
    await watchMainOnce(projectRoot, 'app', first, deps);
    expect(starts).toHaveLength(1);
    expect(tells).toHaveLength(1);
  });

  it('a watch with no failure ends healthy once its time is up', async () => {
    const now = { t: 20_000_000 };
    const runs = [run('test', 'M0', 'success', 1)];
    const next = await watchMainOnce(projectRoot, 'app', merged({ watchUntil: 10_000_000 }), mainDeps(now, runs, ['M0'], [], []));
    expect(next.state).toBe('healthy');
  });
});
