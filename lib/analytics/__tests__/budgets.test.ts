import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const alertBudget = vi.fn(async () => undefined);
vi.mock('@/lib/alerts/service', () => ({ alertBudget: (...args: unknown[]) => alertBudget(...(args as [])) }));

import { flushUsage, recordUsage, resetUsageForTests } from '../ledger';
import { budgetSettings, budgetUse, checkBudgetAlerts, goOnPastBudget, holdForBudget, isPastBudget, overBudget, resetBudgetHoldsForTests, saveBudgetSettings, spanRange, usdFor, setPrice } from '../budgets';
import { STANDARD_LIMITS, type BudgetUse } from '../types';

const setupState = process.env.CODOPTIC_STATE_DIR;
let stateDir: string;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'usage-budgets-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  resetUsageForTests();
  resetBudgetHoldsForTests();
  alertBudget.mockClear();
});

afterEach(async () => {
  resetUsageForTests();
  resetBudgetHoldsForTests();
  await rm(stateDir, { recursive: true, force: true });
  if (setupState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = setupState;
});

const use = (model: string, tokens: number, at = Date.now()) =>
  recordUsage({ at, kind: 'chat', agent: 'codoptic', provider: 'openai', model, inputTokens: tokens, outputTokens: 0, estimated: false });

const settingsWith = (overrides: Partial<Parameters<typeof saveBudgetSettings>[0]>) => ({ on: true, standard: {}, models: {}, agents: {}, ...overrides });

describe('token budgets', () => {
  it('is off by default: nothing is held back, whatever is used', () => {
    use('m-off', 9_000_000_000);
    flushUsage();
    expect(budgetSettings().on).toBe(false);
    expect(overBudget({ model: 'm-off' })).toBeNull();
    expect(budgetUse()).toEqual([]);
  });

  it('turning it on uses the standard limits the person set', () => {
    saveBudgetSettings(settingsWith({ on: true }));
    expect(budgetSettings().standard).toEqual(STANDARD_LIMITS);
  });

  it('a day is the Mac calendar day and a week starts on Monday', () => {
    // Sunday 27 Dec 2026: the week began on Monday 21 Dec and starts again on Monday 28 Dec.
    const sunday = new Date(2026, 11, 27, 12).getTime();
    expect(spanRange('day', sunday)).toMatchObject({ from: '2026-12-27', to: '2026-12-27', resetsAt: new Date(2026, 11, 28).getTime() });
    expect(spanRange('week', sunday)).toMatchObject({ from: '2026-12-21', to: '2026-12-27', resetsAt: new Date(2026, 11, 28).getTime() });
  });

  it('a month is a calendar month', () => {
    const now = new Date(2026, 11, 27, 12).getTime();
    expect(spanRange('month', now)).toMatchObject({ from: '2026-12-01', to: '2026-12-27', resetsAt: new Date(2027, 0, 1).getTime() });
  });

  it('stops a model once its daily limit is used, and names the limit', () => {
    saveBudgetSettings(settingsWith({ models: { 'model-a': { day: 1000 } } }));
    use('model-a', 1200);
    flushUsage();
    const hit = overBudget({ model: 'model-a' });
    expect(hit).toMatchObject({ of: 'model-a', about: 'model', span: 'day', used: 1200, limit: 1000 });
    expect(overBudget({ model: 'model-b' })).toBeNull();
  });

  it('the standard limit applies to a model with none of its own', () => {
    saveBudgetSettings(settingsWith({ standard: { day: 500 } }));
    use('model-c', 600);
    flushUsage();
    expect(overBudget({ model: 'model-c' })).toMatchObject({ span: 'day', limit: 500 });
  });

  it('a conversation that was stopped goes on past the limit only when the person writes again', () => {
    saveBudgetSettings(settingsWith({ models: { 'model-d': { day: 100 } } }));
    use('model-d', 200);
    flushUsage();
    const hit = overBudget({ model: 'model-d' }) as BudgetUse;
    holdForBudget('conversation-1', hit);
    expect(isPastBudget('conversation-1', hit)).toBe(false);
    goOnPastBudget('conversation-1');
    expect(isPastBudget('conversation-1', hit)).toBe(true);
    // Only that conversation, and only that limit.
    expect(isPastBudget('conversation-2', hit)).toBe(false);
  });

  it('starts again after the reset, by itself', () => {
    saveBudgetSettings(settingsWith({ models: { 'model-e': { day: 100 } } }));
    use('model-e', 200);
    flushUsage();
    expect(overBudget({ model: 'model-e' })).not.toBeNull();
    const tomorrow = Date.now() + 2 * 86_400_000;
    expect(overBudget({ model: 'model-e' }, tomorrow)).toBeNull();
  });

  it('alerts once at 80% and once at 100% for each limit and span', async () => {
    saveBudgetSettings(settingsWith({ models: { 'model-f': { day: 1000 } } }));
    use('model-f', 850);
    await checkBudgetAlerts();
    await checkBudgetAlerts();
    expect(alertBudget).toHaveBeenCalledTimes(1);
    expect(alertBudget).toHaveBeenLastCalledWith(expect.objectContaining({ level: 80, label: 'model-f', span: 'day' }));

    use('model-f', 300);
    await checkBudgetAlerts();
    await checkBudgetAlerts();
    expect(alertBudget).toHaveBeenCalledTimes(2);
    expect(alertBudget).toHaveBeenLastCalledWith(expect.objectContaining({ level: 100 }));
  });

  it('sends nothing while the budgets are off', async () => {
    use('model-g', 9_000_000);
    await checkBudgetAlerts();
    expect(alertBudget).not.toHaveBeenCalled();
  });

  it('money appears only for a provider paid by key with a price the person entered', () => {
    expect(usdFor('anthropic', 'claude-x', 1_000_000, 0)).toBeUndefined();
    setPrice('anthropic', 'claude-x', { input: 3, output: 15 });
    expect(usdFor('anthropic', 'claude-x', 1_000_000, 1_000_000)).toBeCloseTo(18, 6);
    setPrice('freerouter', 'fr-x', { input: 3, output: 15 });
    expect(usdFor('freerouter', 'fr-x', 1_000_000, 0)).toBeUndefined();
    expect(usdFor('local', 'l-x', 1_000_000, 0)).toBeUndefined();
  });
});
