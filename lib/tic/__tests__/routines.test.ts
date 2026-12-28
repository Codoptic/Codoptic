import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPaused } from '@/lib/code-space/runtime/pauseSwitch';
import { saveSettings } from '../settings';
import { firstTic } from '../store';
import {
  createRoutine, listRoutines, readRoutineHistory, removeRoutine, routineTools, runRoutineNow, setRoutineEnabled, settleRoutineRuns, startTicScheduler, syncBuiltInRoutines,
  type RunRoutine,
} from '../routines';
import type { Routine, RoutineRun } from '../types';

// The Mac's zone decides the clock times, so the tests pin Sydney, as the timing tests do.
const savedTz = process.env.TZ;
const savedDir = process.env.CODOPTIC_STATE_DIR;
beforeAll(() => { process.env.TZ = 'Australia/Sydney'; });
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz;
});

const MINUTE = 60_000;
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

let dir: string;
let ticId: string;
let stop: (() => void) | null;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-routines-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(at(2026, 6, 10, 8, 0));
  ticId = (await firstTic()).id;
  stop = null;
});

afterEach(async () => {
  stop?.();
  await settleRoutineRuns();
  vi.useRealTimers();
  setPaused(false);
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

/** Moves the fake clock on in steps of a minute, letting each pass finish its file work before the next. */
async function advance(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= MINUTE) {
    await vi.advanceTimersByTimeAsync(Math.min(MINUTE, left));
    await settleRoutineRuns();
  }
}

const recordsFile = () => path.join(dir, 'tic', ticId, 'routines.json');
async function storedRecords(): Promise<Array<Routine & { heldFor?: number | null }>> {
  return JSON.parse(await readFile(recordsFile(), 'utf8'));
}

const ok: RunRoutine = async () => ({ outcome: 'ran' });

describe('scheduler', () => {
  it('saves the next time before the run starts, so a slot runs at most once', async () => {
    const made = await createRoutine(ticId, { kind: 'routine', title: 'Invoices', instruction: 'List overdue invoices', timing: { kind: 'daily', time: '09:00' } });
    const seenNext: Array<number | null | undefined> = [];
    const run = vi.fn<RunRoutine>(async (_tic, routine) => {
      seenNext.push((await storedRecords()).find((item) => item.id === routine.id)?.nextAt);
      return { outcome: 'ran' };
    });
    stop = await startTicScheduler(run);
    await settleRoutineRuns();
    expect(run).not.toHaveBeenCalled();

    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1].id).toBe(made.id);
    // While the run was in progress the record already showed tomorrow's slot.
    expect(seenNext).toEqual([at(2026, 6, 11, 9, 0)]);

    await advance(90 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
    const history = await readRoutineHistory(ticId);
    expect(history.map((row) => row.outcome)).toEqual(['ran']);
  });

  it('records a slot as missed when it is more than 24 hours late, and runs it once when less', async () => {
    await createRoutine(ticId, { kind: 'routine', title: 'Brief', instruction: 'Brief', timing: { kind: 'daily', time: '09:00' } });
    vi.setSystemTime(at(2026, 6, 12, 10, 0));
    const run = vi.fn<RunRoutine>(ok);
    stop = await startTicScheduler(run);
    await settleRoutineRuns();
    expect(run).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['missed']);
    expect((await storedRecords())[0]?.nextAt).toBe(at(2026, 6, 13, 9, 0));
    stop();
    stop = null;

    // Off from 09:00 on 10 June until 20:00 the same day: eleven hours late, so one run.
    await rm(recordsFile());
    vi.setSystemTime(at(2026, 6, 10, 8, 0));
    await createRoutine(ticId, { kind: 'routine', title: 'Late', instruction: 'Late', timing: { kind: 'daily', time: '09:00' } });
    vi.setSystemTime(at(2026, 6, 10, 20, 0));
    const lateRun = vi.fn<RunRoutine>(ok);
    stop = await startTicScheduler(lateRun);
    await settleRoutineRuns();
    expect(lateRun).toHaveBeenCalledTimes(1);
    expect(lateRun.mock.calls[0]?.[1].title).toBe('Late');
  });

  it('holds a routine through quiet hours that cross midnight, runs reminders, and skips check-ins', async () => {
    await saveSettings(ticId, { quiet: { from: '21:00', to: '07:00' }, checkin: { everyMinutes: 60, from: '06:00', to: '23:59' } });
    vi.setSystemTime(at(2026, 6, 10, 20, 30));
    await syncBuiltInRoutines(ticId);
    await createRoutine(ticId, { kind: 'routine', title: 'Night task', instruction: 'Do it', timing: { kind: 'daily', time: '23:30' } });
    await createRoutine(ticId, { kind: 'reminder', title: 'Call Sam', instruction: 'Call Sam', timing: { kind: 'once', at: '2026-06-10T22:15' } });
    const ran: Array<{ title: string; kind: string; at: number }> = [];
    const run: RunRoutine = async (_tic, routine) => {
      ran.push({ title: routine.title, kind: routine.kind, at: Date.now() });
      return { outcome: 'ran' };
    };
    stop = await startTicScheduler(run);
    await settleRoutineRuns();

    await advance(60 * MINUTE * 3 + 15 * MINUTE); // to 23:45
    expect(ran.map((item) => item.title)).toEqual(['Call Sam']);

    await advance(7 * 60 * MINUTE + 14 * MINUTE); // to 06:59 the next day: the routine is still held
    expect(ran.map((item) => item.title)).toEqual(['Call Sam']);

    await advance(6 * MINUTE); // 07:05: quiet has ended
    expect(ran.map((item) => item.title)).toEqual(['Call Sam', 'Night task']);

    const history = await readRoutineHistory(ticId, 500);
    expect(history.filter((row) => row.outcome === 'held').map((row) => row.title)).toEqual(['Night task']);
    expect(history.some((row) => row.outcome === 'skipped' && row.title === 'Check-ins' && row.note === 'Quiet hours.')).toBe(true);
    // No check-in ran during quiet hours; the first one after quiet is at 07:30, after this step ends.
    expect(ran.filter((item) => item.kind === 'checkin')).toEqual([]);
  });

  it('records a skipped slot while paused and runs again once the pause is off', async () => {
    await createRoutine(ticId, { kind: 'routine', title: 'Half hourly', instruction: 'Check', timing: { kind: 'every', minutes: 30 } });
    setPaused(true);
    const run = vi.fn<RunRoutine>(ok);
    stop = await startTicScheduler(run);
    await settleRoutineRuns();
    await advance(30 * MINUTE); // 08:30 falls during the pause
    expect(run).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['skipped']);

    setPaused(false);
    await advance(30 * MINUTE); // 09:00
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('keeps a one-off reminder through a pause and says it once the pause ends', async () => {
    await createRoutine(ticId, { kind: 'reminder', title: 'Call Sam', instruction: 'Call Sam', timing: { kind: 'once', at: '2026-06-10T08:30' }, private: true });
    setPaused(true);
    const run = vi.fn<RunRoutine>(ok);
    stop = await startTicScheduler(run);
    await advance(60 * MINUTE);
    expect(run).not.toHaveBeenCalled();
    setPaused(false);
    await advance(2 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1].private).toBe(true);
  });

  it('catches up a check-in once when the Mac wakes the same day inside its hours', async () => {
    await saveSettings(ticId, { checkin: { everyMinutes: 60, from: '08:00', to: '20:00' } });
    await syncBuiltInRoutines(ticId);
    vi.setSystemTime(at(2026, 6, 10, 11, 30));
    const run = vi.fn<RunRoutine>(ok);
    stop = await startTicScheduler(run);
    await settleRoutineRuns();
    expect(run).toHaveBeenCalledTimes(1);
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['ran']);
  });

  it('turns a routine off after three failures in a row and says why', async () => {
    await createRoutine(ticId, { kind: 'routine', title: 'Watch mail', instruction: 'Look at mail', timing: { kind: 'every', minutes: 5 } });
    const run = vi.fn<RunRoutine>(async () => ({ outcome: 'failed', note: 'Mail refused' }));
    stop = await startTicScheduler(run);
    await settleRoutineRuns();
    await advance(15 * MINUTE);
    expect(run).toHaveBeenCalledTimes(3);

    const [routine] = await listRoutines(ticId);
    expect(routine?.enabled).toBe(false);
    expect(routine?.nextAt).toBeNull();

    await advance(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(3);
    const failed = (await readRoutineHistory(ticId)).filter((row) => row.outcome === 'failed');
    expect(failed).toHaveLength(3);
    // History is newest first: the third failure, which turned the routine off, comes first.
    expect(failed[0]?.note).toBe('Turned off after 3 failures in a row. Mail refused');
    expect(failed[2]?.note).toBe('Mail refused');
  });

  it('turns a one-off reminder off after it has run', async () => {
    const reminder = await createRoutine(ticId, { kind: 'reminder', title: 'Pay rent', instruction: 'Pay rent', timing: { kind: 'once', at: '2026-06-10T08:30' } });
    const run = vi.fn<RunRoutine>(ok);
    stop = await startTicScheduler(run);
    await settleRoutineRuns();
    await advance(30 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
    const [stored] = await listRoutines(ticId);
    expect(stored?.id).toBe(reminder.id);
    expect(stored?.enabled).toBe(false);
    expect(stored?.nextAt).toBeNull();
  });

  it('keeps one scheduler: a second start replaces the runner and does not double a run', async () => {
    await createRoutine(ticId, { kind: 'routine', title: 'Once a day', instruction: 'Do', timing: { kind: 'daily', time: '08:10' } });
    const first = vi.fn<RunRoutine>(ok);
    const second = vi.fn<RunRoutine>(ok);
    const stopFirst = await startTicScheduler(first);
    stop = await startTicScheduler(second);
    await settleRoutineRuns();
    await advance(15 * MINUTE);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    stopFirst();
  });
});

describe('built-in routines', () => {
  it('makes one brief and one check-in from the settings, and keeps them in step', async () => {
    await saveSettings(ticId, { briefAt: '07:30', watches: ['Invoices', 'Council news'], checkin: { everyMinutes: 60, from: '08:00', to: '20:00' } });
    await syncBuiltInRoutines(ticId);
    await syncBuiltInRoutines(ticId);
    let routines = await listRoutines(ticId);
    expect(routines.map((item) => item.kind).sort()).toEqual(['brief', 'checkin']);
    const brief = routines.find((item) => item.kind === 'brief');
    expect(brief?.timing).toEqual({ kind: 'daily', time: '07:30' });
    expect(brief?.instruction).toContain('Invoices; Council news');
    expect(routines.find((item) => item.kind === 'checkin')?.timing).toEqual({ kind: 'every', minutes: 60 });

    await saveSettings(ticId, { watches: ['Council news'] });
    await syncBuiltInRoutines(ticId);
    routines = await listRoutines(ticId);
    expect(routines.find((item) => item.kind === 'brief')?.instruction).toContain('these watches: Council news');
    expect(routines.find((item) => item.kind === 'brief')?.instruction).not.toContain('Invoices');
    expect(routines).toHaveLength(2);

    await saveSettings(ticId, { briefAt: null });
    await syncBuiltInRoutines(ticId);
    routines = await listRoutines(ticId);
    expect(routines.map((item) => item.kind)).toEqual(['checkin']);
  });

  it('cannot be removed by the routine tool or by removeRoutine', async () => {
    await saveSettings(ticId, { checkin: { everyMinutes: 60, from: '08:00', to: '20:00' } });
    await syncBuiltInRoutines(ticId);
    const [checkin] = await listRoutines(ticId);
    expect(checkin?.kind).toBe('checkin');
    await expect(removeRoutine(ticId, checkin!.id)).rejects.toThrow('Built-in routines are set in Settings.');
    const remove = routineTools().find((tool) => tool.spec.name === 'remove_routine')!;
    const outcome = await remove.run({ id: checkin!.id }, { ticId, via: 'phone' });
    expect(outcome.failed).toBe(true);
    expect(await listRoutines(ticId)).toHaveLength(1);
  });
});

describe('creating routines', () => {
  it('limits the person to ten routines and reminders', async () => {
    for (let index = 0; index < 10; index += 1) {
      await createRoutine(ticId, { kind: 'routine', title: `Task ${index}`, instruction: 'Do it', timing: { kind: 'daily', time: '09:00' } });
    }
    await expect(createRoutine(ticId, { kind: 'routine', title: 'One too many', instruction: 'Do it', timing: { kind: 'daily', time: '09:00' } })).rejects.toThrow('You have 10 routines.');
    await setRoutineEnabled(ticId, (await listRoutines(ticId))[0]!.id, false);
    expect((await listRoutines(ticId))[0]?.nextAt).toBeNull();
  });

  it('shows the next three times in Australian English in the create_routine preview', () => {
    const tool = routineTools().find((item) => item.spec.name === 'create_routine')!;
    const action = tool.describe({ title: 'Invoices', instruction: 'List overdue invoices', timing: { kind: 'daily', time: '09:00' } });
    expect(action.kind).toBe('routine');
    expect(action.preview).toContain('Next:');
    expect((action.preview ?? '').split('Next:')[1]!.split('9:00').length - 1).toBe(3);
    expect(() => tool.describe({ title: 'Bad', instruction: 'x', timing: { kind: 'daily', time: '25:99' } })).not.toThrow();
  });

  it('saves a reminder from the reminder tool as a reminder', async () => {
    const tool = routineTools().find((item) => item.spec.name === 'create_reminder')!;
    const outcome = await tool.run({ title: 'Bins out', when: { kind: 'daily', time: '18:00' } }, { ticId, via: 'phone' });
    expect(outcome.failed).toBeUndefined();
    const [made] = await listRoutines(ticId);
    expect(made?.kind).toBe('reminder');
    expect(made?.timing).toEqual({ kind: 'daily', time: '18:00' });
  });

  it('works out the date for “on Friday”, so it happens once', async () => {
    const tool = routineTools().find((item) => item.spec.name === 'create_reminder')!;
    const outcome = await tool.run({ title: 'Power bill', when: { kind: 'once', day: 5, time: '09:00' } }, { ticId, via: 'phone' });
    expect(outcome.failed).toBeUndefined();
    const [made] = await listRoutines(ticId);
    const at = new Date((made!.timing as { at: string }).at);
    expect([made!.timing.kind, at.getDay(), at.getHours()]).toEqual(['once', 5, 9]);
    expect(at.getTime()).toBeGreaterThan(Date.now());
    expect(at.getTime() - Date.now()).toBeLessThanOrEqual(7 * 86_400_000);
  });
});

describe('history', () => {
  it('lists the newest rows first', async () => {
    const made = await createRoutine(ticId, { kind: 'routine', title: 'Ping', instruction: 'Ping', timing: { kind: 'every', minutes: 5 } });
    const run = vi.fn<RunRoutine>(ok);
    const row = await runRoutineNow(ticId, made.id, run);
    expect(row.outcome).toBe('ran');
    const rows: RoutineRun[] = await readRoutineHistory(ticId);
    expect(rows[0]?.routineId).toBe(made.id);
  });
});
