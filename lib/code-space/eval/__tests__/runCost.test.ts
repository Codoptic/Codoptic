// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPrice } from '@/lib/analytics/budgets';
import type { EvalCase } from '../caseStore';
import { compareCodeSpaceItem } from '../compareItem';
import { addTurnTokens } from '../runAttempt';
import { compareEstimate } from '../estimate';
import { changeStore, loadStore } from '../../../evals/store';

// E1 point 2: the price of a comparison comes from the tokens the kept runs really used, at the person's own price.

let state: string;
let previousState: string | undefined;
beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'cs-runcost-'));
  previousState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  await rm(state, { recursive: true, force: true });
});

const caseOf = (id: string): EvalCase => ({ id, item: 'agent:cost', input: 'Say hi', expected: 'Says hi', checks: [{ kind: 'contains', text: 'hi' }], savedAt: 0, expectedFromRun: false });

describe('tokens of a run', () => {
  it('adds each model turn that reports a count, and ignores a turn that reports none', () => {
    let total = addTurnTokens(undefined, { promptTokens: 100, completionTokens: 20 });
    total = addTurnTokens(total, { ms: 5 });
    total = addTurnTokens(total, { promptTokens: 50, completionTokens: 7 });
    expect(total).toEqual({ input: 150, output: 27 });
  });

  it('is undefined until a turn reports a count, so a run with no count is never shown as free', () => {
    expect(addTurnTokens(undefined, { ms: 5 })).toBeUndefined();
  });

  it('is kept on each run record by the comparison, with the judge tokens left out', async () => {
    const out = await compareCodeSpaceItem({
      itemId: 'code-space:agent:cost',
      projectRoot: null,
      cases: [caseOf('k1')],
      baseline: { label: 'Now', text: 'Say hi.' },
      candidate: { label: 'Changed', text: 'Say hi briefly.' },
      runs: 2,
      attempt: async () => ({ answer: 'hi there', tokens: { input: 40, output: 6 } }),
      judge: async () => null,
      sleep: async () => undefined,
    });
    expect(out.runsFinished).toBe(4);
    const store = await loadStore('code-space:agent:cost');
    expect(store.records).toHaveLength(4);
    expect(store.records.every((record) => record.tokens?.input === 40 && record.tokens?.output === 6)).toBe(true);
  });
});

describe('the price estimate', () => {
  it('is the kept runs average tokens at the person\'s own price, per run', async () => {
    setPrice('openai', 'cost-model', { input: 1, output: 2 });
    await changeStore('code-space:agent:cost', (store) => {
      store.records.push({ caseId: 'a', version: 'v1', run: 0, outcome: 'pass', judged: false, seconds: 1, tokens: { input: 1000, output: 500 } });
      store.records.push({ caseId: 'a', version: 'v1', run: 1, outcome: 'fail', judged: false, seconds: 1, tokens: { input: 2000, output: 700 } });
    });
    const estimate = await compareEstimate('agent:cost', 'openai', 'cost-model');
    expect(estimate.keptRuns).toBe(2);
    // Averages 1500 in and 600 out: 1500 x $1 per million + 600 x $2 per million = $0.0027 per run.
    expect(estimate.usdPerRun).toBeCloseTo(0.0027, 6);
  });

  it('has no figure before any run is kept', async () => {
    setPrice('openai', 'cost-model', { input: 1, output: 2 });
    expect(await compareEstimate('agent:cost', 'openai', 'cost-model')).toEqual({ free: false, keptRuns: 0 });
  });

  it('has no figure when the model has no price, even with kept runs', async () => {
    await changeStore('code-space:agent:cost', (store) => {
      store.records.push({ caseId: 'a', version: 'v1', run: 0, outcome: 'pass', judged: false, seconds: 1, tokens: { input: 10, output: 10 } });
    });
    const estimate = await compareEstimate('agent:cost', 'openai', 'no-price-model');
    expect(estimate.keptRuns).toBe(1);
    expect(estimate.usdPerRun).toBeUndefined();
  });

  it('has no price and is free for a plan or a local model, whatever a price says', async () => {
    setPrice('local', 'cost-local', { input: 1, output: 2 });
    await changeStore('code-space:agent:cost', (store) => {
      store.records.push({ caseId: 'a', version: 'v1', run: 0, outcome: 'pass', judged: false, seconds: 1, tokens: { input: 10, output: 10 } });
    });
    const local = await compareEstimate('agent:cost', 'local', 'cost-local');
    expect(local).toMatchObject({ free: true });
    expect(local.usdPerRun).toBeUndefined();
    expect(await compareEstimate('agent:cost', 'nvidia', 'nvidia/any')).toMatchObject({ free: true });
  });
});
