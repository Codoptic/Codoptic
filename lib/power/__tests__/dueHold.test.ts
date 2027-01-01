import { processShared } from '@/lib/processShared';
import { describe, expect, it } from 'vitest';
import { createDueHold, DUE_WINDOW_MS } from '../alwaysOn';

/** A pretend clock and fake jobs: every step is one tick of the scheduler, no timers and no waiting. */
function rig(start: number) {
  const state = { now: start, dueAt: [] as number[], working: 0, mode: 'always' as 'always' | 'mains' | 'off', failing: false, holds: 0, releases: 0 };
  const hold = createDueHold({
    now: () => state.now,
    dueAt: async () => {
      if (state.failing) throw new Error('store unreadable');
      return state.dueAt;
    },
    working: () => state.working,
    mode: () => state.mode,
    hold: () => {
      state.holds += 1;
      return () => {
        state.releases += 1;
      };
    },
  });
  return { state, hold };
}

const MIN = 60_000;
const T0 = Date.parse('2027-01-02T09:00:00Z');

describe('the wake hold for Tic jobs', () => {
  it('holds only when a job is due within 10 minutes, and ends after the window', async () => {
    const { state, hold } = rig(T0);
    state.dueAt = [T0 + 30 * MIN];
    await hold.tick();
    await hold.tick();
    expect(hold.holding()).toBe(false);
    state.now = T0 + 21 * MIN;
    await hold.tick();
    await hold.tick();
    expect(hold.holding()).toBe(true);
    state.now = T0 + 31 * MIN;
    state.dueAt = [T0 + 24 * 60 * MIN];
    await hold.tick();
    await hold.tick();
    expect(hold.holding()).toBe(false);
  });

  it('holds while a job runs, however far off its next due time is, and ends when it finishes', async () => {
    const { state, hold } = rig(T0);
    state.dueAt = [T0 + 24 * 60 * MIN];
    state.working = 1;
    await hold.tick();
    await hold.tick();
    expect(hold.holding()).toBe(true);
    state.working = 0;
    await hold.tick();
    expect(hold.holding()).toBe(true);
    await hold.tick();
    expect(hold.holding()).toBe(false);
    expect(state.releases).toBe(1);
  });

  it('never holds a job that was due long ago and is still waiting (for example in quiet hours)', async () => {
    const { state, hold } = rig(T0);
    state.dueAt = [T0 - 30 * MIN];
    await hold.tick();
    await hold.tick();
    await hold.tick();
    expect(hold.holding()).toBe(false);
    expect(state.holds).toBe(0);
  });

  it('does not flip on one busy look: a single tick that sees work does not hold', async () => {
    const { state, hold } = rig(T0);
    state.working = 1;
    await hold.tick();
    state.working = 0;
    await hold.tick();
    await hold.tick();
    expect(state.holds).toBe(0);
  });

  it('is released at once when the store cannot be read, so a failure never keeps the Mac awake', async () => {
    const { state, hold } = rig(T0);
    state.working = 1;
    await hold.tick();
    await hold.tick();
    expect(hold.holding()).toBe(true);
    state.failing = true;
    await hold.tick();
    expect(hold.holding()).toBe(false);
  });

  it('is off while Keep awake is set to Off, so it does not hold the Mac against that choice', async () => {
    const { state, hold } = rig(T0);
    state.working = 1;
    state.mode = 'off';
    await hold.tick();
    await hold.tick();
    await hold.tick();
    expect(hold.holding()).toBe(false);
    expect(state.holds).toBe(0);
  });

  it('stop ends a hold that is on', async () => {
    const { state, hold } = rig(T0);
    state.working = 1;
    await hold.tick();
    await hold.tick();
    hold.stop();
    expect(hold.holding()).toBe(false);
    expect(state.releases).toBe(1);
  });

  it('counts the due window as ten minutes', () => {
    expect(DUE_WINDOW_MS).toBe(10 * MIN);
  });
});

describe('what counts as a job still running', () => {
  it('counts Tic routine work and Code Space background jobs that are not finished, and nothing else', async () => {
    const { workingNow } = await import('../alwaysOn');
    const jobs = processShared<Map<string, { done: boolean }>>('backgroundJobs.jobs', () => new Map());
    jobs.clear();
    jobs.set('job:a', { done: false });
    jobs.set('job:b', { done: true });
    expect(workingNow()).toBe(1);
    jobs.set('job:a', { done: true });
    expect(workingNow()).toBe(0);
    jobs.clear();
  });
});
