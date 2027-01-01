// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EvalCase } from '../caseStore';
import { compareCodeSpaceItem, type Attempt } from '../compareItem';
import { loadStore } from '../../../evals/store';

let project: string;
let state: string;
let previousState: string | undefined;

const caseOf = (id: string, input: string, expected: string, checks: EvalCase['checks'] = []): EvalCase => ({
  id, item: 'agent:reviewer', input, expected, checks, savedAt: 0, expectedFromRun: true,
});
const noWait = async () => undefined;
const outageError = () => Object.assign(new Error('The model did not answer.'), { status: 503 });

beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), 'cs-compare-project-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'cs-compare-state-'));
  previousState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  execFileSync('git', ['init', '-q'], { cwd: project });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: project });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: project });
  writeFileSync(path.join(project, 'a.txt'), 'a\n');
  execFileSync('git', ['add', 'a.txt'], { cwd: project });
  execFileSync('git', ['commit', '-q', '-m', 'start'], { cwd: project });
  writeFileSync(path.join(project, 'a.txt'), 'edited by the person\n');
});

afterEach(async () => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  await rm(project, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

const base = (overrides: Partial<Parameters<typeof compareCodeSpaceItem>[0]> = {}) => ({
  itemId: 'code-space:agent:reviewer:test',
  projectRoot: project as string | null,
  cases: [caseOf('c1', 'Review A', 'Says A is fine'), caseOf('c2', 'Review B', 'Says B is fine')],
  baseline: { label: 'Version 1', text: 'Version one text' },
  candidate: { label: 'Version 2', text: 'Version two text' },
  runs: 3,
  sleep: noWait,
  attempt: (async () => ({ answer: 'Says A is fine' })) as Attempt,
  judge: async () => true,
  ...overrides,
});

describe('a Code Space compare', () => {
  it('leaves the project git status identical and removes every copy', async () => {
    const before = execFileSync('git', ['status', '--porcelain'], { cwd: project, encoding: 'utf8' });
    const dirs: string[] = [];
    const outcome = await compareCodeSpaceItem(base({
      attempt: async ({ dir }) => {
        dirs.push(dir);
        writeFileSync(path.join(dir, 'a.txt'), 'changed in the copy\n');
        return { answer: 'Says A is fine' };
      },
    }));
    expect(outcome.runsFinished).toBe(12);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: project, encoding: 'utf8' })).toBe(before);
    expect(dirs).toHaveLength(12);
    expect(dirs.some((dir) => existsSync(dir))).toBe(false);
  });

  it('an outage is "not run", never a fail, and the verdict says nothing was counted', async () => {
    const outcome = await compareCodeSpaceItem(base({ attempt: async () => { throw outageError(); } }));
    const store = await loadStore('code-space:agent:reviewer:test');
    expect(store.records.some((record) => record.outcome === 'outage')).toBe(true);
    expect(store.records.some((record) => record.outcome === 'pass' || record.outcome === 'fail')).toBe(false);
    expect(outcome.stoppedEarly).toMatch(/did not answer/);
    expect(outcome.verdict.overall).toBe('not run');
    expect(outcome.verdict.counts.worse).toBe(0);
  });

  it('a stop keeps the finished runs and records the rest as stopped', async () => {
    const controller = new AbortController();
    let calls = 0;
    const outcome = await compareCodeSpaceItem(base({
      signal: controller.signal,
      attempt: async () => {
        calls += 1;
        if (calls === 6) {
          controller.abort();
          throw new Error('The run was stopped.');
        }
        return { answer: 'Says A is fine' };
      },
    }));
    const store = await loadStore('code-space:agent:reviewer:test');
    expect(outcome.stopped).toBe(true);
    const finished = store.records.filter((record) => record.outcome === 'pass' || record.outcome === 'fail');
    const stopped = store.records.filter((record) => record.outcome === 'stopped');
    expect(finished.length).toBe(5);
    expect(stopped.length).toBe(12 - 5);
    expect(store.records.filter((record) => record.outcome !== 'stopped' && record.outcome !== 'pass' && record.outcome !== 'fail')).toHaveLength(0);
  });

  it('a case with code checks is decided by them, with no judge call', async () => {
    const judge = vi.fn(async () => true);
    await compareCodeSpaceItem(base({
      cases: [caseOf('c1', 'Review A', 'Says A is fine', [{ kind: 'contains', text: 'NOT THERE' }])],
      judge,
    }));
    expect(judge).not.toHaveBeenCalled();
    const store = await loadStore('code-space:agent:reviewer:test');
    expect(store.records.every((record) => record.outcome === 'fail' && !record.judged)).toBe(true);
  });

  it('the judge is blind: it gets the expected result and the answer, never a version name or text', async () => {
    const judge = vi.fn(async () => true);
    await compareCodeSpaceItem(base({ judge }));
    expect(judge).toHaveBeenCalled();
    for (const call of judge.mock.calls) {
      const [expected, answer] = call as unknown as [string, string];
      expect(typeof expected).toBe('string');
      expect(typeof answer).toBe('string');
      const joined = JSON.stringify([expected, answer]);
      expect(joined).not.toContain('Version 1');
      expect(joined).not.toContain('Version two text');
      expect(joined).not.toContain('Version one text');
    }
  });

  it('an unclear judge answer is not judged, neither a pass nor a fail', async () => {
    await compareCodeSpaceItem(base({ judge: async () => null }));
    const store = await loadStore('code-space:agent:reviewer:test');
    expect(store.records.every((record) => record.outcome === 'unjudged')).toBe(true);
  });
});
