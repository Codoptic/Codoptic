import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodeAgentContext } from '../tools/context';
import { recordVerdict } from '../tools/verdictTools';

// Re-bench sys8: a fact-checker recorded "pass" over a 73 KB spec with "all match" for whole modules after a few reads;
// the blind judge found a 120 s demotion window stated as 12 s. A fact-check's verdict now carries its checks, each with
// a line of source quoted, and the quote has to be in the file.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-verdict-'));
  await writeFile(path.join(root, 'nimClient.js'), "const x = 1;\n\n// how long a failing model sits out\nconst DEMOTE_MS = 120000;\nmodule.exports = { DEMOTE_MS };\n");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ctx = (minChecks?: number) => ({ root, ...(minChecks ? { verdictEvidence: { minChecks } } : {}) }) as unknown as CodeAgentContext;
const call = (input: Record<string, unknown>) => ({ id: 'v', name: 'record_verdict', input });
const demotion = (claim: string, holds: boolean, quote = 'const DEMOTE_MS = 120000;', line = 4) => ({ claim, file: 'nimClient.js', line, quote, holds });

describe('record_verdict on a fact-check', () => {
  it('refuses checks whose quote is not in the cited file, and says which', async () => {
    const context = ctx(2);
    const result = await recordVerdict(call({ verdict: 'pass', checks: [demotion('demotion is 120 s', true), demotion('demotion is 12 s', true, 'const DEMOTE_MS = 12000;')] }), context);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/at least 2 checks whose quote is found in the cited file, and 1 of the 2 sent were/);
    expect(result.content).toMatch(/check 2: quote not found in nimClient\.js/);
    expect(context.recordedVerdict).toBeUndefined();
  });

  it('refuses a pass with no checks at all', async () => {
    const result = await recordVerdict(call({ verdict: 'pass' }), ctx(4));
    expect(result.isError).toBe(true);
  });

  it('finds a quote whatever its spacing, and corrects a wrong line number', async () => {
    const context = ctx(1);
    const result = await recordVerdict(call({ verdict: 'pass', checks: [demotion('demotion is 120 s', true, '  const   DEMOTE_MS =\n 120000;', 40)] }), context);
    expect(result.content).toMatch(/^Verdict recorded: pass, on 1 checks/);
    expect(context.recordedVerdict).toEqual({ status: 'pass' });
  });

  it('records concerns, with the evidence, when a check does not hold, even under a pass', async () => {
    const context = ctx(1);
    const result = await recordVerdict(call({ verdict: 'pass', checks: [demotion('Model demotion lasts 12 s', false, 'const DEMOTE_MS = 120000;', 3)] }), context);
    expect(result.content).toMatch(/^Recorded as concerns, not pass/);
    expect(context.recordedVerdict).toEqual({
      status: 'concerns',
      concern: 'Claims that do not hold (1):\n- Model demotion lasts 12 s — the source says: `const DEMOTE_MS = 120000;` (nimClient.js:4)',
    });
  });

  it('refuses a file outside the project', async () => {
    const result = await recordVerdict(call({ verdict: 'pass', checks: [{ claim: 'c', file: '../../etc/hosts', quote: 'localhost localhost', holds: true }] }), ctx(1));
    expect(result.content).toMatch(/outside the project/);
  });

  it('keeps a long concern whole, where it used to stop at 300 characters', async () => {
    const context = ctx();
    const concern = 'x'.repeat(2_000);
    await recordVerdict(call({ verdict: 'concerns', concern }), context);
    expect(context.recordedVerdict).toEqual({ status: 'concerns', concern });
  });

  it('asks a reviewer that is not a fact-check for no checks', async () => {
    const context = ctx();
    expect((await recordVerdict(call({ verdict: 'pass' }), context)).content).toBe('Verdict recorded: pass.');
  });

  it('reports a claim found wrong even when its quote is not in the file, and does not record a pass (review finding)', async () => {
    const context = ctx(1);
    const result = await recordVerdict(call({ verdict: 'pass', checks: [demotion('demotion is 120 s', true), demotion('the cap is 3000', false, 'const TTS_MAX = 3000;')] }), context);
    expect(result.content).toMatch(/^Recorded as concerns, not pass: 1 of your checks/);
    expect(context.recordedVerdict).toEqual({
      status: 'concerns',
      concern: 'Claims the checker found wrong, without a source line it could quote (1):\n- the cap is 3000 (nimClient.js)',
    });
  });

  it('does not count a check that does not say whether the claim holds', async () => {
    const context = ctx(1);
    const result = await recordVerdict(call({ verdict: 'pass', checks: [{ claim: 'demotion is 120 s', file: 'nimClient.js', quote: 'const DEMOTE_MS = 120000;' }] }), context);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/check 1: holds is not true or false/);
  });

  it('does not follow a link inside the project to a file outside it', async () => {
    const { symlink } = await import('node:fs/promises');
    const outside = await mkdtemp(path.join(process.cwd(), '.tmp-verdict-outside-'));
    try {
      await writeFile(path.join(outside, 'secret.txt'), 'the outside text is here\n');
      await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
      const result = await recordVerdict(call({ verdict: 'pass', checks: [{ claim: 'c', file: 'link.txt', quote: 'the outside text is here', holds: true }] }), ctx(1));
      expect(result.content).toMatch(/link\.txt is outside the project/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

