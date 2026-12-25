import { describe, expect, it } from 'vitest';
import { buildSummary, providerDown, scoreOf } from '../summary';
import type { TaskResult } from '../runTask';

function attempt(over: Partial<TaskResult> & { task?: string; ok?: boolean } = {}): TaskResult {
  const { ok = true, ...rest } = over;
  return {
    task: 't1',
    attempt: 1,
    grade: { ok, detail: ok ? 'ok' : 'nope' },
    seconds: 100,
    toolCalls: 10,
    toolErrors: 0,
    recoverableErrors: 0,
    editFailures: 0,
    turns: 3,
    tools: {},
    stop: 'run.completed',
    answer: '',
    ...rest,
  };
}

describe('providerDown', () => {
  it('stops after the limit of consecutive outages, and never when the limit is zero', () => {
    expect(providerDown(3, 3)).toBe(true);
    expect(providerDown(2, 3)).toBe(false);
    expect(providerDown(9, 0)).toBe(false);
  });
});

describe('buildSummary', () => {
  it('leaves outage attempts out of the pass rate and reports them apart', () => {
    const results = [attempt({ attempt: 1 }), attempt({ attempt: 2, grade: { ok: false, detail: 'x' } }), attempt({ attempt: 3, outage: 'rate_limit', grade: { ok: false, detail: 'down' } })];
    const summary = buildSummary('l', 'm', results);
    expect(summary.counted).toBe(2);
    expect(summary.passRate).toBe(0.5);
    expect(summary.outages).toMatchObject({ attempts: 1, kinds: { rate_limit: 1 } });
    expect(summary.perTask.t1!.scores).toEqual(['pass', 'fail', 'outage']);
  });

  it('gives every score, the median and the range per task', () => {
    const results = [attempt({ seconds: 50 }), attempt({ attempt: 2, seconds: 90, grade: { ok: false, detail: 'x' } }), attempt({ attempt: 3, seconds: 70 })];
    const task = buildSummary('l', 'm', results).perTask.t1!;
    expect(task.medianSeconds).toBe(70);
    expect(task.secondsRange).toEqual([50, 90]);
    expect(task.passes).toBe(2);
  });

  it('sums cost and time only when every attempt recorded it, and never turns a missing field into zero', () => {
    const recorded = attempt({ costUsd: 0.5, timeSplit: { wallMs: 100, modelMs: 60, toolMs: 20, personMs: 0, harnessMs: 20 } });
    const old = attempt({ attempt: 2 });
    const summary = buildSummary('l', 'm', [recorded, old]);
    expect(summary.costUsd).toBe(0.5);
    expect(summary.timeSplit).toBeNull();
    expect(buildSummary('l', 'm', [recorded, { ...recorded, attempt: 2 }]).timeSplit).toEqual({ wallMs: 200, modelMs: 120, toolMs: 40, personMs: 0, harnessMs: 40 });
  });

  it('lists every model that answered a turn, so a mixed comparison can be flagged', () => {
    const summary = buildSummary('l', 'm', [attempt({ modelsByTurn: ['fr-code', 'fr-fast'] })]);
    expect(summary.models).toEqual(['fr-code', 'fr-fast']);
  });

  it('reads a result that has no outage fields as an ordinary attempt', () => {
    expect(scoreOf(attempt())).toBe('pass');
    expect(scoreOf(attempt({ outage: 'upstream', grade: { ok: false, detail: '' } }))).toBe('outage');
  });
});
