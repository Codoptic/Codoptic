import { describe, expect, it, vi } from 'vitest';
import { plan, runRepeats, type RepeatRecord } from '../repeats';

describe('repeats: order and outcomes', () => {
  it('alternates the two versions within each case, so a failing provider hits both', () => {
    const order = plan(['c1'], ['A', 'B'], 2).map((item) => `${item.version}${item.run}`);
    expect(order).toEqual(['A0', 'B0', 'B1', 'A1']);
  });

  it('records each run and keeps the counts', async () => {
    const out = await runRepeats({ caseIds: ['c1'], versions: ['A', 'B'], runs: 2, run: async (_c, version) => ({ outcome: version === 'A' ? 'pass' : 'fail', judged: false }) });
    expect(out.records).toHaveLength(4);
    expect(out.records.filter((record) => record.outcome === 'pass')).toHaveLength(2);
    expect(out.stopped).toBe(false);
  });

  it('an outage is retried, then recorded as an outage, never a fail', async () => {
    const sleep = vi.fn(async () => undefined);
    const out = await runRepeats({
      caseIds: ['c1'], versions: ['A', 'B'], runs: 1, outageRetries: 2, outageStop: 0, sleep,
      run: async () => ({ outcome: 'outage', judged: false }),
    });
    expect(out.records.every((record) => record.outcome === 'outage')).toBe(true);
    expect(out.records.some((record) => record.outcome === 'fail')).toBe(false);
    expect(sleep).toHaveBeenCalledTimes(4);
  });

  it('an outage that clears on a retry is counted as the run it became', async () => {
    let calls = 0;
    const out = await runRepeats({
      caseIds: ['c1'], versions: ['A', 'B'], runs: 1, outageRetries: 2, sleep: async () => undefined,
      run: async () => { calls += 1; return calls === 1 ? { outcome: 'outage', judged: false } : { outcome: 'pass', judged: false }; },
    });
    expect(out.records[0]?.outcome).toBe('pass');
  });

  it('three outages in a row stop the queue early, and the rest are recorded as stopped', async () => {
    const out = await runRepeats({
      caseIds: ['c1', 'c2', 'c3'], versions: ['A', 'B'], runs: 2, outageRetries: 0, outageStop: 3, sleep: async () => undefined,
      run: async () => ({ outcome: 'outage', judged: false }),
    });
    expect(out.stoppedEarly).toMatch(/3 runs in a row/);
    expect(out.records).toHaveLength(12);
    expect(out.records.filter((record) => record.outcome === 'stopped').length).toBe(9);
  });

  it('a thrown error is an error record, not a pass and not a crash', async () => {
    const out = await runRepeats({ caseIds: ['c1'], versions: ['A', 'B'], runs: 1, run: async () => { throw new Error('bad input'); } });
    expect(out.records.every((record) => record.outcome === 'error')).toBe(true);
  });
});

describe('repeats: stop', () => {
  it('Stop keeps what finished and records the rest as stopped, and those read back the same after a restart', async () => {
    const controller = new AbortController();
    const saved: RepeatRecord[] = [];
    let finished = 0;
    const out = await runRepeats({
      caseIds: ['c1', 'c2'], versions: ['A', 'B'], runs: 3, signal: controller.signal,
      onRecord: (record) => { saved.push(record); },
      run: async () => {
        finished += 1;
        if (finished === 5) controller.abort();
        return { outcome: 'pass', judged: false };
      },
    });
    expect(out.stopped).toBe(true);
    const done = out.records.filter((record) => record.outcome === 'pass');
    expect(done).toHaveLength(4);
    expect(out.records.filter((record) => record.outcome === 'stopped')).toHaveLength(8);
    // The file written during the run is the same list the caller got back.
    expect(saved).toEqual(out.records);
  });
});
