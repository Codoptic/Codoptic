import { describe, expect, it } from 'vitest';
import { createRunSpendMeter } from '../spendMeter';

describe('createRunSpendMeter', () => {
  it('does not stop an ordinary long run on cumulative resent context', () => {
    const meter = createRunSpendMeter('freerouter', {});
    for (let turn = 0; turn < 40; turn += 1) meter.record({ promptTokens: 30_000, completionTokens: 800 });
    expect(meter.exhausted()).toBe(false);
    expect(meter.usd()).toBe(0);
  });

  // Re-bench sys3: a free FreeRouter run with a 190k-token thread hit the old 6M cap after about 30 turns, and its reviewers,
  // which share the meter, never ran.
  it('lets a free provider run hundreds of turns at a full context window, and warns no one early', () => {
    const meter = createRunSpendMeter('freerouter', {});
    for (let turn = 0; turn < 500; turn += 1) meter.record({ promptTokens: 190_000, completionTokens: 1_000 });
    expect(meter.exhausted()).toBe(false);
    expect(meter.warnSoft()).toBe(false);
  });

  it('never stops a run on a paid provider unless a limit is set', () => {
    const paid = createRunSpendMeter('openai', {});
    for (let turn = 0; turn < 400; turn += 1) paid.record({ promptTokens: 190_000, completionTokens: 1_000 });
    expect(paid.usd()).toBeGreaterThan(200);
    expect(paid.exhausted()).toBe(false);
  });

  it('prices paid providers and honours env overrides', () => {
    const paid = createRunSpendMeter('openai', {});
    paid.record({ promptTokens: 1_000_000, completionTokens: 0 });
    expect(paid.usd()).toBeCloseTo(3);
    const capped = createRunSpendMeter('freerouter', { CODE_SPACE_MAX_RUN_TOKENS: '1000', CODE_SPACE_INPUT_USD_PER_M: '1' });
    capped.record({ promptTokens: 1500, completionTokens: 0 });
    expect(capped.exhausted()).toBe(true);
    expect(capped.usd()).toBeGreaterThan(0);
  });
});
