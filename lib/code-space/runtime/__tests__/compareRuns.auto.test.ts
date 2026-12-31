import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { createAgentEvent, type AgentEventType } from '../events';
import { discardComparison, keepTry, loadComparison, resumeComparisons, startComparison, stopComparison, switchTry, type Comparison } from '../compareRuns';
import type { AgentRuntimeRequest } from '../run/schemas';
import type { Gathered } from '../tryEvidence';
import type { TryEvidence } from '../tryChooser';

let dir: string;
let repo: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'compare-auto-')));
  repo = path.join(dir, 'repo');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  await mkdir(repo, { recursive: true });
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});
afterEach(async () => {
  process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const request = (): AgentRuntimeRequest => ({ sessionId: 's', projectRoot: repo, projectName: 'p', messages: [{ role: 'user', content: 'Change a.txt' }], model: '', providerId: 'openai', apiKey: '', openTabs: [], mode: 'code', autonomy: 'full_access_local', attachments: [] });
const models = [{ providerId: 'openai' as const, model: 'first' }, { providerId: 'openai' as const, model: 'second' }];
const event = (type: AgentEventType, runId: string, payload: unknown = {}): AgentSSEEvent => ({ type: 'structured_event', event: createAgentEvent({ type, runId, payload }) }) as AgentSSEEvent;

/** Writes its model's name into a.txt; `first` also adds a file. `first` passes its own checks, `second` does not. */
async function agent(req: AgentRuntimeRequest, emit: (event: AgentSSEEvent) => void) {
  emit(event('run.created', `run:${req.model}`));
  await writeFile(path.join(req.projectRoot, 'a.txt'), `${req.model}\n`);
  if (req.model === 'first') await writeFile(path.join(req.projectRoot, 'new file.txt'), 'x\n');
  emit(event('run.completed', `run:${req.model}`, { status: req.model === 'first' ? 'verified' : 'needs_review' }));
}

/** Evidence stand-in: `first` passes, `second` fails its check after the change. The real diffs still come from git. */
const gather = async (comparison: Comparison): Promise<Gathered> => {
  const tries: TryEvidence[] = comparison.tries.map((item) => ({
    index: item.index,
    done: item.state === 'done',
    diff: '',
    filesChanged: item.files.map((file) => file.path),
    changedLines: item.files.reduce((sum, file) => sum + file.added + file.removed, 0),
    checks: [{ name: 'tests', before: false, after: item.index === 0 }],
    ownVerified: item.verified,
    deletedTests: false,
    unrelatedFiles: [],
  }));
  return { tries, tests: [], notes: [] };
};

describe('choosing automatically', () => {
  it('keeps the winner through the keep path, and says why', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent, { choose: 'auto', gather });
    await finished;
    const result = (await loadComparison(comparison.id))!;
    expect(result.kept).toBe(0);
    expect(result.choice).toMatchObject({ winner: 0, keptBy: 'automatic' });
    expect(result.choice!.reason).toMatch(/Try 1 passes the checks/);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('first\n');
    expect(git('status', '--porcelain').trim()).toBe('M a.txt\n?? "new file.txt"');
  });

  it('keeps nothing by itself when no try passes, and shows the best one', async () => {
    const failing = async (comparison: Comparison) => {
      const evidence = await gather(comparison);
      return { ...evidence, tries: evidence.tries.map((item) => ({ ...item, checks: [{ name: 'tests', before: false, after: false }] })) };
    };
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent, { choose: 'auto', gather: failing });
    await finished;
    const result = (await loadComparison(comparison.id))!;
    expect(result.kept).toBeUndefined();
    // Both fail the same check; the smaller change (try 2: 2 lines, against 3) is the one shown.
    expect(result.choice).toMatchObject({ best: 1 });
    expect(result.choice!.winner).toBeUndefined();
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n');
  });

  it('puts another try in place of the kept one, and takes the first one back out', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent, { choose: 'auto', gather });
    await finished;
    expect((await loadComparison(comparison.id))!.kept).toBe(0);
    await switchTry(comparison.id, 1);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('second\n');
    expect(await readFile(path.join(repo, 'new file.txt'), 'utf8').catch(() => 'gone')).toBe('gone');
    expect((await loadComparison(comparison.id))!.kept).toBe(1);
    await discardComparison(comparison.id);
  });

  it('leaves the choice to the person when the comparison is not automatic', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent, { gather });
    await finished;
    const result = (await loadComparison(comparison.id))!;
    expect(result.kept).toBeUndefined();
    expect(result.choice).toBeUndefined();
  });
});

const three = [{ providerId: 'openai' as const, model: 'first' }, { providerId: 'openai' as const, model: 'second' }, { providerId: 'openai' as const, model: 'third' }];
/** Try 'first' finishes; the others run until they are stopped. */
async function blocking(req: AgentRuntimeRequest, emit: (event: AgentSSEEvent) => void, signal: AbortSignal) {
  if (req.model === 'first') return agent(req, emit);
  emit(event('run.created', `run:${req.model}`));
  await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
}
const passFirst = async (comparison: Comparison): Promise<Gathered> => ({
  tries: comparison.tries.map((item) => ({ index: item.index, done: item.state === 'done', diff: '', filesChanged: item.files.map((file) => file.path), changedLines: 1, checks: [{ name: 'keep', before: true, after: item.index === 0 }], ownVerified: item.verified, deletedTests: false, unrelatedFiles: [] })),
  tests: [],
  notes: [],
});
const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('stopping the others early', () => {
  it('stops the others after the grace period, once the gatherer confirms the passing try’s checks, and still chooses among what finished', async () => {
    const timers: Array<() => void> = [];
    const ran: string[] = [];
    const { comparison, finished } = await startComparison(request(), three, 60_000, blocking, {
      choose: 'auto', gather: passFirst, checks: [{ name: 'keep', command: 'node', args: ['check.js'] }],
      run: async (_cmd, cwd) => {
        ran.push(cwd);
        return true;
      },
      schedule: (fn) => timers.push(fn),
    });
    for (let i = 0; i < 200 && timers.length === 0; i++) await pause();
    expect(timers).toHaveLength(1);
    timers[0]!();
    await finished;
    const result = (await loadComparison(comparison.id))!;
    expect(result.tries.map((item) => item.state)).toEqual(['done', 'stopped', 'stopped']);
    expect(ran).toHaveLength(1);
    expect(result.kept).toBe(0);
  });

  it('does not stop the others on the run’s own word when the gatherer cannot confirm its checks', async () => {
    const timers: Array<() => void> = [];
    const { comparison, finished } = await startComparison(request(), three, 60_000, blocking, {
      choose: 'auto', gather: passFirst, checks: [{ name: 'keep', command: 'node', args: ['check.js'] }],
      run: async () => false,
      schedule: (fn) => timers.push(fn),
    });
    for (let i = 0; i < 200 && timers.length === 0; i++) await pause();
    timers[0]!();
    // The others keep working: wait for them to show as working, then give a stop time to happen if it would.
    const states = async () => (await loadComparison(comparison.id))!.tries.map((item) => item.state);
    for (let i = 0; i < 200 && (await states()).join() !== 'done,working,working'; i++) await pause();
    for (let i = 0; i < 10; i++) await pause();
    expect(await states()).toEqual(['done', 'working', 'working']);
    stopComparison(comparison.id);
    await finished;
  });
});

describe('a restart in the middle of choosing', () => {
  it('chooses once from the saved results, keeps once, and keeping twice is refused', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent);
    await finished;
    // Cut off while choosing: the record says automatic and holds no choice yet.
    const file = path.join(process.env.CODOPTIC_STATE_DIR!, '_comparisons', `${comparison.id}.json`);
    const record = JSON.parse(await readFile(file, 'utf8'));
    record.choose = 'auto';
    await writeFile(file, JSON.stringify(record));

    await Promise.all([resumeComparisons(), resumeComparisons()]);
    // No project check runs here, and a try's own word does not decide: nothing is kept by itself. Wait for the choice to be saved.
    for (let i = 0; i < 200 && !(await loadComparison(comparison.id))!.choice; i++) await pause();
    const first = (await loadComparison(comparison.id))!;
    expect(first.kept).toBeUndefined();
    expect(first.choice).toMatchObject({ best: 1 });
    expect(first.choice!.winner).toBeUndefined();

    await resumeComparisons();
    await pause();
    expect((await loadComparison(comparison.id))!.choice!.at).toBe(first.choice!.at);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n');

    // The person keeps one try; a second keep is refused.
    await keepTry(comparison.id, 1);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('second\n');
    await expect(keepTry(comparison.id, 0)).rejects.toThrow(/already kept/);
    await discardComparison(comparison.id);
  });
});
