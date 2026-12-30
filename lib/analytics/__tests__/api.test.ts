import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { budgetsView, filterFrom, forgetBefore, saveBudgets, usageExport } from '../api';
import { flushUsage, recordUsage, resetUsageForTests, usageRows } from '../ledger';
import { resetBudgetHoldsForTests } from '../budgets';

const setupState = process.env.CODOPTIC_STATE_DIR;
let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'usage-api-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetUsageForTests();
  resetBudgetHoldsForTests();
});

afterEach(async () => {
  resetUsageForTests();
  resetBudgetHoldsForTests();
  await rm(stateDir, { recursive: true, force: true });
  if (setupState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = setupState;
});

describe('usage routes', () => {
  it('reads a validated filter and names a bad one', () => {
    expect(filterFrom('http://x/api/analytics/usage?days=7&kind=chat')).toEqual({ ok: true, filter: { days: 7, kind: 'chat' } });
    expect(filterFrom('http://x/api/analytics/usage?days=9000').ok).toBe(false);
    expect(filterFrom('http://x/api/analytics/usage?agent=nobody').ok).toBe(false);
    expect(filterFrom('http://x/api/analytics/usage').ok && filterFrom('http://x/api/analytics/usage')).toMatchObject({ filter: { days: 30 } });
  });

  it('exports counts with no id of a run or a session, and escapes a formula', async () => {
    recordUsage({ at: Date.now(), kind: 'chat', agent: 'codoptic', provider: 'openai', model: 'm', project: '=HYPERLINK("x")', runId: 'RUN-SECRET-123', sessionId: 'SESSION-XYZ', inputTokens: 10, outputTokens: 5, estimated: false });
    flushUsage();
    const csv = await usageExport('http://x/api/analytics/usage/export?format=csv&days=30').text();
    expect(csv.split('\n')[0]).toBe('day,time,kind,agent,provider,model,project,input_tokens,output_tokens,cached_tokens,usd,ms,tools,estimated,source');
    expect(csv).not.toContain('RUN-SECRET-123');
    expect(csv).not.toContain('SESSION-XYZ');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    const json = await usageExport('http://x/api/analytics/usage/export?format=json&days=30').text();
    expect(json).not.toContain('RUN-SECRET-123');
    expect(json).not.toContain('SESSION-XYZ');
    expect(JSON.parse(json)[0]).toMatchObject({ model: 'm', inputTokens: 10 });
    expect(usageRows({ days: 30 })).toHaveLength(1);
  });

  it('refuses a bad export format', () => {
    expect(usageExport('http://x/api/analytics/usage/export?format=xml').status).toBe(400);
  });

  it('forgets only with a date, and says how many it removed', async () => {
    expect(forgetBefore({ before: 'soon' }).status).toBe(400);
    expect(forgetBefore({ before: '2020-01-01', extra: true }).status).toBe(400);
    const ok = forgetBefore({ before: '2020-01-01' });
    expect(ok.status).toBe(200);
    expect(typeof (await ok.json()).removed).toBe('number');
  });

  it('says so, and removes nothing, when the usage record is not open', async () => {
    const dir = process.env.CODOPTIC_STATE_DIR;
    resetUsageForTests();
    delete process.env.CODOPTIC_STATE_DIR;
    try {
      const closed = forgetBefore({ before: '2020-01-01' });
      expect(closed.status).toBe(409);
      expect((await closed.json()).error.message).toMatch(/nothing was removed/);
    } finally {
      if (dir === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = dir;
    }
  });

  it('saves the limits and a price, and refuses a limit that is not a number of tokens', async () => {
    expect(saveBudgets({ settings: { on: true, standard: { day: -5 }, models: {}, agents: {} } }).status).toBe(400);
    const saved = saveBudgets({
      settings: { on: true, standard: {}, models: { 'model-z': { day: 1000 } }, agents: {} },
      price: { provider: 'anthropic', model: 'model-z', input: 3, output: 15 },
    });
    expect(saved.status).toBe(200);
    const view = budgetsView();
    expect(view.settings.on).toBe(true);
    expect(view.settings.models['model-z']).toEqual({ day: 1000 });
    expect(view.prices['anthropic/model-z']).toEqual({ input: 3, output: 15 });
    expect(saveBudgets({ price: { provider: 'freerouter', model: 'fr-x', input: 1, output: 1 } }).status).toBe(200);
    expect(budgetsView().prices['freerouter/fr-x']).toBeUndefined();
  });
});
