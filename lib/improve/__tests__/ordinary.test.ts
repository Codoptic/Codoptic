// @vitest-environment node
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runImprove } from '../loop';
import { decideKeep } from '../keepRule';
import { readNumber } from '../measure';
import { forgetSleep, lookAtClock } from '../../code-space/runtime/macSleep';
import { buildHarness, type Harness } from './loopHarness';

/** Ordinary situations from brief point 9. A pretend clock stands in for a ten-minute measure, so the test takes seconds. */
let base: string;
const made: Harness[] = [];
beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'improve-ordinary-'));
});
afterEach(async () => {
  forgetSleep();
  await fs.rm(base, { recursive: true, force: true });
});

const setDelay = async (folder: string, value: number | string) => {
  await fs.writeFile(path.join(folder, 'src', 'speed.ts'), `export const DELAY = ${value};\n`);
};
const signal = () => new AbortController().signal;
const isBest = (folder: string) => folder.includes('-best');

describe('ordinary situations keep working (brief point 9)', () => {
  it('a measure that the Mac slept through is thrown away, measured again, and never counted', async () => {
    let slept = false;
    const h = await buildHarness({
      base,
      agent: async (folder) => {
        await setDelay(folder, 150);
        return { idea: 'lower the delay' };
      },
      settings: { maxRounds: 1 },
      measure: async (folder) => {
        if (isBest(folder)) return { ok: true, value: 200, durationMs: 0 };
        if (!slept) {
          // The Mac sleeps in the middle of the first trial measure: a nap of ten minutes is recorded around it.
          slept = true;
          // A real sleep leaves a long gap between two looks at the clock. The measure runs for a few ms after the gap opens.
          lookAtClock(Date.now() - 10 * 60_000);
          lookAtClock(Date.now() + 60_000);
          await new Promise((resolve) => setTimeout(resolve, 5));
          return { ok: true, value: 9999, durationMs: 0 };
        }
        return { ok: true, value: 150, durationMs: 0 };
      },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: signal(), persist: h.persist });
    expect(done.rounds[0]).toMatchObject({ status: 'kept', trialMedian: 150 });
    expect(done.rounds[0]!.trialRuns).not.toContain(9999);
  });

  it('a pretend ten-minute measure: the loop stops at its time limit, not after a real ten minutes', async () => {
    let clock = 1_000_000;
    const h = await buildHarness({
      base,
      agent: async () => ({ idea: 'no real change' }),
      settings: { timeLimitMs: 25 * 60_000 },
      measure: async () => {
        clock += 10 * 60_000;
        return { ok: true, value: 200, durationMs: 10 * 60_000 };
      },
    });
    made.push(h);
    h.ports.now = () => clock;
    const done = await runImprove(h.state, h.ports, { signal: signal(), persist: h.persist });
    expect(done.status).toBe('out_of_time');
  });

  it('a check that fails once is one discarded round, and the loop goes on and keeps a later real gain', async () => {
    let checkCalls = 0;
    const h = await buildHarness({
      base,
      agent: async (folder) => {
        await setDelay(folder, 150);
        return { idea: 'lower the delay' };
      },
      settings: { maxRounds: 2, checksCommand: 'node scripts/checks.mjs' },
      checks: async (folder) => {
        // The starting version's checks pass; only the tries are flaky.
        if (isBest(folder)) return { ok: true, detail: 'passed' };
        checkCalls += 1;
        // The first check fails for no lasting reason (a flaky test); the next ones pass.
        return checkCalls === 1 ? { ok: false, detail: 'one flaky test' } : { ok: true, detail: 'passed' };
      },
    });
    made.push(h);
    const done = await runImprove(h.state, h.ports, { signal: signal(), persist: h.persist });
    expect(done.rounds[0]).toMatchObject({ status: 'checks_failed' });
    expect(done.rounds[1]).toMatchObject({ status: 'kept' });
    expect(done.status).toBe('out_of_rounds');
  });

  it('several numbers in one output are not read as a number: the measure errors instead of guessing', () => {
    const rule = { kind: 'line' as const, pattern: 'time: (\\d+) ms' };
    expect(readNumber('time: 900 ms\ntime: 1100 ms\n', rule).ok).toBe(false);
  });

  it('a higher-is-better unit moving from 900 to 1.1 s is a gain; lower-is-better the same numbers are a loss', () => {
    const best = [900, 901, 899, 900, 902, 898, 900, 901, 899, 900];
    const trial = [1100, 1101, 1099, 1100, 1102, 1098, 1100, 1101, 1099, 1100];
    expect(decideKeep({ best, trial, direction: 'higher', final: true }).verdict).toBe('keep');
    expect(decideKeep({ best, trial, direction: 'lower', final: true }).verdict).toBe('discard');
  });
});
