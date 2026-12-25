import { describe, expect, it } from 'vitest';
import { runQueue, type QueueItem } from '../attempts';
import type { TaskResult } from '../runTask';

const policy = { outageRetries: 2, outageWaitMs: 1, outageStop: 3, sleep: async () => undefined };

function result(item: QueueItem, retry: number, over: Partial<TaskResult> = {}): TaskResult {
  return { task: item.task.id, attempt: item.attempt, retry, grade: { ok: true, detail: 'ok' }, seconds: 1, toolCalls: 1, toolErrors: 0, recoverableErrors: 0, editFailures: 0, turns: 1, tools: {}, stop: 'run.completed', answer: '', ...over };
}

describe('runQueue', () => {
  it('retries an attempt that ends on an outage, and the retry that passes counts as a pass', async () => {
    const calls: number[] = [];
    const outcome = await runQueue([{ task: { id: 'a' }, attempt: 1 }], 1, async (item, retry) => {
      calls.push(retry);
      return retry === 0 ? result(item, retry, { outage: 'rate_limit', grade: { ok: false, detail: 'down' } }) : result(item, retry);
    }, policy);
    expect(calls).toEqual([0, 1]);
    expect(outcome.results.map((r) => [r.retry, r.outage ?? null, r.grade.ok])).toEqual([
      [0, 'rate_limit', false],
      [1, null, true],
    ]);
    expect(outcome.stoppedEarly).toBeUndefined();
  });

  it('gives up after the retry limit, and the attempt is an outage, not a fail', async () => {
    const outcome = await runQueue([{ task: { id: 'a' }, attempt: 1 }], 1, async (item, retry) => result(item, retry, { outage: 'upstream', grade: { ok: false, detail: 'x' } }), { ...policy, outageStop: 0 });
    expect(outcome.results).toHaveLength(3);
    expect(outcome.results.every((r) => r.outage === 'upstream')).toBe(true);
  });

  it('stops early when the provider is down, and reports the attempts it did not run', async () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ task: { id: `t${i}` }, attempt: 1 }));
    const outcome = await runQueue(items, 1, async (item, retry) => result(item, retry, { outage: 'model_missing', grade: { ok: false, detail: 'x' } }), { ...policy, outageRetries: 0 });
    expect(outcome.results).toHaveLength(3);
    expect(outcome.stoppedEarly).toContain('model_missing');
    expect(outcome.notRun).toBe(3);
  });

  it('does not count a real agent failure as an outage, so the provider stop does not fire', async () => {
    const items = Array.from({ length: 4 }, (_, i) => ({ task: { id: `t${i}` }, attempt: 1 }));
    const outcome = await runQueue(items, 1, async (item, retry) => result(item, retry, { grade: { ok: false, detail: 'wrong answer' } }), policy);
    expect(outcome.results).toHaveLength(4);
    expect(outcome.stoppedEarly).toBeUndefined();
  });
});
