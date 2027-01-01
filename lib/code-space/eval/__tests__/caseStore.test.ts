// @vitest-environment node
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EVAL_CASE_BYTES, EVAL_CASE_LIMIT, listCases, saveCase } from '../caseStore';

const ITEM = 'agent:reviewer';
let project: string;
let state: string;
let previousState: string | undefined;

beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), 'cs-eval-project-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'cs-eval-state-'));
  previousState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
});

afterEach(async () => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  await rm(project, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('saving a case into the project', () => {
  it('writes one case under .codoptic/evals/<item>/ with the input and the answer, mode 0600', async () => {
    const saved = await saveCase(project, ITEM, { input: 'Review the login form', expected: 'Flags the missing CSRF token', answer: 'It flags the missing CSRF token.', runId: 'abc123' });
    expect(saved.ok).toBe(true);
    const dir = path.join(project, '.codoptic', 'evals', 'agent-reviewer');
    const files = await readdir(dir);
    expect(files.filter((name) => name.endsWith('.json'))).toHaveLength(1);
    const mode = (await stat(path.join(dir, files.find((name) => name.endsWith('.json'))!))).mode & 0o777;
    expect(mode).toBe(0o600);
    const { cases } = await listCases(project, ITEM);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ input: 'Review the login form', expected: 'Flags the missing CSRF token', answer: 'It flags the missing CSRF token.', runId: 'abc123' });
  });

  it('refuses a second press on the same input', async () => {
    expect((await saveCase(project, ITEM, { input: 'Same question', expected: 'A' })).ok).toBe(true);
    const again = await saveCase(project, ITEM, { input: 'Same question', expected: 'B' });
    expect(again.ok).toBe(false);
    expect((await listCases(project, ITEM)).cases).toHaveLength(1);
  });

  it('refuses the 201st case of one item, and keeps the first 200', async () => {
    for (let index = 0; index < EVAL_CASE_LIMIT; index += 1) {
      const saved = await saveCase(project, ITEM, { input: `Case ${index}`, expected: 'ok' });
      expect(saved.ok).toBe(true);
    }
    const refused = await saveCase(project, ITEM, { input: 'Case 200', expected: 'ok' });
    expect(refused.ok).toBe(false);
    expect((await listCases(project, ITEM)).cases).toHaveLength(EVAL_CASE_LIMIT);
  });

  it('refuses a case over 64 KB', async () => {
    const big = 'x'.repeat(EVAL_CASE_BYTES + 1);
    const refused = await saveCase(project, ITEM, { input: 'Too long', expected: big });
    expect(refused.ok).toBe(false);
    expect((await listCases(project, ITEM)).cases).toHaveLength(0);
  });

  it('refuses an item name that could leave the evals folder', async () => {
    const refused = await saveCase(project, 'agent:../../etc', { input: 'x', expected: 'y' });
    expect(refused.ok).toBe(false);
  });

  it('reads the cases back the same after a restart (a fresh read from disk)', async () => {
    await saveCase(project, ITEM, { input: 'First', expected: 'one' });
    await saveCase(project, ITEM, { input: 'Second', expected: 'two' });
    const first = (await listCases(project, ITEM)).cases.map((item) => [item.id, item.input, item.expected]);
    const second = (await listCases(project, ITEM)).cases.map((item) => [item.id, item.input, item.expected]);
    expect(second).toEqual(first);
    expect(first.map((row) => row[1]).sort()).toEqual(['First', 'Second']);
  });

  it('keeps both cases when two windows save at once', async () => {
    const results = await Promise.all([
      saveCase(project, ITEM, { input: 'Window one', expected: 'a' }),
      saveCase(project, ITEM, { input: 'Window two', expected: 'b' }),
    ]);
    expect(results.every((result) => result.ok)).toBe(true);
    const inputs = (await listCases(project, ITEM)).cases.map((item) => item.input).sort();
    expect(inputs).toEqual(['Window one', 'Window two']);
  });

  it('an item with no cases lists as empty, not as an error', async () => {
    expect(await listCases(project, 'skill:never-saved')).toEqual({ cases: [], skipped: 0 });
  });
});
