// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runProjectReviewEval } from '../projectEval';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-review-eval-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('project review eval', () => {
  it('asks for the cases folder and recordings when they are missing', async () => {
    const result = await runProjectReviewEval(root);
    expect(result.code).toBe(2);
    expect(result.output).toMatch(/\.codoptic\/review-eval\/cases/);
    expect(result.output).toMatch(/recordings\.json/);
  });

  it('refuses a recording that has no answer for a case', async () => {
    const cases = path.join(root, '.codoptic', 'review-eval', 'cases', 'half');
    await mkdir(cases, { recursive: true });
    await writeFile(path.join(cases, 'case.json'), JSON.stringify({
      title: 'Halve a number',
      diffs: [{ file: 'a.js', diff: '+export const half = (n, d) => n / d;' }],
      faults: [{ file: 'a.js', line: 1 }],
    }));
    await writeFile(path.join(root, '.codoptic', 'review-eval', 'recordings.json'), '{}');
    const result = await runProjectReviewEval(root);
    expect(result.code).toBe(1);
    expect(result.output).toMatch(/No recording/);
  });
});
