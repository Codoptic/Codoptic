/** Check-ins with nothing new skip the model call and say why in the history; watches always run. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSettings } from '../settings';
import { appendEntry, firstTic, updateState } from '../store';
import { readRoutineHistory, settleRoutineRuns, startTicScheduler, syncBuiltInRoutines, type RunRoutine } from '../routines';

const MINUTE = 60_000;
const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let ticId: string;
let stop: (() => void) | null;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-checkin-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(2026, 5, 10, 10, 0));
  ticId = (await firstTic()).id;
  stop = null;
});

afterEach(async () => {
  stop?.();
  await settleRoutineRuns();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

async function advance(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= MINUTE) {
    await vi.advanceTimersByTimeAsync(Math.min(MINUTE, left));
    await settleRoutineRuns();
  }
}

async function setUp(watches: string[]) {
  await saveSettings(ticId, { checkin: { everyMinutes: 60, from: '00:00', to: '23:59' }, quiet: null, watches });
  await syncBuiltInRoutines(ticId);
  const run = vi.fn<RunRoutine>(async () => ({ outcome: 'ran' }));
  stop = await startTicScheduler(run);
  await settleRoutineRuns();
  return run;
}

describe('check-ins with nothing new', () => {
  it('skip the model when nothing changed, and say why in the history', async () => {
    const run = await setUp([]);
    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
    const [latest] = await readRoutineHistory(ticId);
    expect(latest?.outcome).toBe('skipped');
    expect(latest?.note).toBe('Nothing new since the last check-in, so the model was not called.');
  });

  it('run again when the person writes, and when a task changes', async () => {
    const run = await setUp([]);
    await advance(60 * MINUTE);
    await appendEntry(ticId, { role: 'you', text: 'Anything due?', via: 'mac' });
    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
    await updateState(ticId, (state) => {
      state.tasks.push({ id: 't_1', title: 'Send invoice', status: 'open', createdAt: Date.now(), updatedAt: Date.now() });
    });
    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('always run when watches are set, and say the watches need the model', async () => {
    const run = await setUp(['overdue invoices']);
    await advance(60 * MINUTE);
    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
    const rows = await readRoutineHistory(ticId);
    expect(rows.every((row) => row.outcome === 'ran')).toBe(true);
    expect(rows[0]?.note).toContain('Watches are read by the model');
  });

  it('a failed check-in is looked at again, not skipped', async () => {
    await saveSettings(ticId, { checkin: { everyMinutes: 60, from: '00:00', to: '23:59' }, quiet: null, watches: [] });
    await syncBuiltInRoutines(ticId);
    const run = vi.fn<RunRoutine>(async () => ({ outcome: 'failed', note: 'model down' }));
    stop = await startTicScheduler(run);
    await settleRoutineRuns();
    await advance(60 * MINUTE);
    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
