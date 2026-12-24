import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { comparisonDiff, discardComparison, keepTry, listComparisons, loadComparison, startComparison, stopComparison } from '../compareRuns';
import { addWorktree } from '../worktreeManager';
import { createAgentEvent, type AgentEventType } from '../events';
import type { AgentRuntimeRequest } from '../run/schemas';

let dir: string;
let repo: string;
const saved = process.env.CODOPTIC_STATE_DIR;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'compare-')));
  repo = path.join(dir, 'repo');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  await mkdir(path.join(repo, 'node_modules', 'dep'), { recursive: true });
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n');
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  await writeFile(path.join(repo, 'node_modules', 'dep', 'index.js'), '1\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});
afterEach(async () => {
  process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const request = (): AgentRuntimeRequest => ({ sessionId: 's', projectRoot: repo, projectName: 'p', messages: [{ role: 'user', content: 'Change a.txt' }], model: '', providerId: 'openai', apiKey: 'sk-secret-value', openTabs: [], mode: 'code', toolBudget: 10, autonomy: 'full_access_local', attachments: [] });
const models = [{ providerId: 'openai' as const, model: 'first', apiKey: 'sk-secret-value' }, { providerId: 'openai' as const, model: 'second' }];
const event = (type: AgentEventType, runId: string, payload: unknown = {}): AgentSSEEvent => ({ type: 'structured_event', event: createAgentEvent({ type, runId, payload }) }) as AgentSSEEvent;

/** A stand-in for the agent: writes its model's name into a.txt in the folder it was given. */
async function agent(req: AgentRuntimeRequest, emit: (event: AgentSSEEvent) => void) {
  emit(event('run.created', `run:${req.model}`));
  expect(lstatSync(path.join(req.projectRoot, 'node_modules')).isSymbolicLink()).toBe(true);
  await writeFile(path.join(req.projectRoot, 'a.txt'), `${req.model}\n`);
  if (req.model === 'first') await writeFile(path.join(req.projectRoot, 'new file.txt'), 'x\ny\n');
  emit(event('message.assistant.completed', `run:${req.model}`, { content: `${req.model} did it` }));
  emit(event('run.completed', `run:${req.model}`, { status: req.model === 'first' ? 'verified' : 'needs_review' }));
}

describe('the same task on several models', () => {
  it('runs each in its own copy with the installed dependencies, and leaves the person\'s files alone', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent);
    await finished;
    const result = (await loadComparison(comparison.id))!;
    expect(result.tries.map((item) => [item.state, item.verified, item.summary])).toEqual([['done', true, 'first did it'], ['done', false, 'second did it']]);
    // The dependency link is not part of the result.
    expect(result.tries[0]!.files).toEqual([{ path: 'a.txt', added: 1, removed: 1 }, { path: 'new file.txt', added: 2, removed: 0 }]);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('one\n');
    expect(git('status', '--porcelain')).toBe('');
    expect(git('worktree', 'list').trim().split('\n')).toHaveLength(1);
    expect(await readFile(path.join(repo, 'node_modules', 'dep', 'index.js'), 'utf8')).toBe('1\n');
    expect(JSON.stringify(await listComparisons())).not.toContain('sk-secret-value');
  });

  it('applies the kept one as uncommitted changes, once', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent);
    await finished;
    expect(comparisonDiff((await loadComparison(comparison.id))!, 1)).toContain('+second');
    await keepTry(comparison.id, 0);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('first\n');
    expect(await readFile(path.join(repo, 'new file.txt'), 'utf8')).toBe('x\ny\n');
    await expect(keepTry(comparison.id, 1)).rejects.toThrow(/already kept/);
    await discardComparison(comparison.id);
    expect(git('branch', '--list', 'codoptic/*')).toBe('');
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('first\n');
  });

  // QA pass 9: two requests at once applied both models' changes to the person's files.
  it('keeps only one result when two are asked for at once', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent);
    await finished;
    const settled = await Promise.allSettled([keepTry(comparison.id, 0), keepTry(comparison.id, 1)]);
    expect(settled.map((item) => item.status)).toEqual(['fulfilled', 'rejected']);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('first\n');
  });

  // QA pass 9: a try cut off by a server stop has a working copy and no branch; discarding deleted the only copy.
  it('saves unfinished work of an interrupted try before discarding', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent);
    await finished;
    git('branch', '-D', `codoptic/${comparison.tries[0]!.worktreeId}`);
    const again = addWorktree(repo, comparison.tries[0]!.worktreeId);
    await writeFile(path.join(again.path, 'halfway.txt'), 'kept\n');
    const file = path.join(process.env.CODOPTIC_STATE_DIR!, '_comparisons', `${comparison.id}.json`);
    const record = JSON.parse(await readFile(file, 'utf8'));
    delete record.tries[0].branch;
    await writeFile(file, JSON.stringify(record));
    const discarded = await discardComparison(comparison.id);
    expect(discarded.tries[0]!.error).toContain(`codoptic/${comparison.tries[0]!.worktreeId}`);
    expect(git('show', `codoptic/${comparison.tries[0]!.worktreeId}:halfway.txt`)).toBe('kept\n');
  });

  it('applies nothing when the person changed the same file meanwhile', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, agent);
    await finished;
    await writeFile(path.join(repo, 'a.txt'), 'mine\n');
    await expect(keepTry(comparison.id, 0)).rejects.toThrow(/Nothing was applied[\s\S]*codoptic\/compare-/);
    expect(await readFile(path.join(repo, 'a.txt'), 'utf8')).toBe('mine\n');
    expect(git('status', '--porcelain').trim()).toBe('M a.txt');
  });

  it('keeps the other when one fails, keeps partial work on Stop, and refuses a folder without git', async () => {
    const { comparison, finished } = await startComparison(request(), models, 60_000, async (req, emit, signal) => {
      if (req.model === 'second') {
        emit(event('run.created', 'run:second'));
        throw new Error('upstream exploded');
      }
      await agent(req, emit);
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    });
    setTimeout(() => stopComparison(comparison.id), 400);
    await finished;
    const result = (await loadComparison(comparison.id))!;
    expect(result.tries[1]).toMatchObject({ error: 'upstream exploded', files: [] });
    expect(result.tries[0]).toMatchObject({ state: 'stopped', branch: `codoptic/compare-${comparison.id}-0` });
    await expect(startComparison({ ...request(), projectRoot: dir }, models, 1_000, agent)).rejects.toThrow(/needs a git repository/);
    await expect(startComparison(request(), models.slice(0, 1), 1_000, agent)).rejects.toThrow(/Choose 2 to 4/);
    expect(await loadComparison('../../etc')).toBeNull();
  });
});
