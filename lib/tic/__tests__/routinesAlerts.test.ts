/** A routine that fails three times in a row is turned off with one alert; the alert is not repeated for the same streak. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoutine, listRoutines, runRoutineNow, setRoutineChannel, setRoutineEnabled, setStreakAlert, type RunRoutine } from '../routines';
import { firstTic } from '../store';
import type { Routine, RoutineRun } from '../types';

const savedDir = process.env.CODOPTIC_STATE_DIR;
let dir: string;
let ticId: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-alerts-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  ticId = (await firstTic()).id;
});

afterEach(async () => {
  setStreakAlert(null);
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
});

async function makeRoutine(extra: Partial<Parameters<typeof createRoutine>[1]> = {}): Promise<Routine> {
  return createRoutine(ticId, { kind: 'routine', title: 'Overdue invoices', instruction: 'List overdue invoices', timing: { kind: 'daily', time: '07:30' }, ...extra });
}

const failing = (note?: string): RunRoutine => async () => ({ outcome: 'failed', ...(note ? { note } : {}) });
const working: RunRoutine = async () => ({ outcome: 'ran' });

async function runTimes(routine: Routine, run: RunRoutine, times: number): Promise<RoutineRun[]> {
  const rows: RoutineRun[] = [];
  for (let i = 0; i < times; i += 1) rows.push(await runRoutineNow(ticId, routine.id, run));
  return rows;
}

const alertsOf = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.map((call) => ({ ticId: call[0], title: (call[1] as Routine).title, reason: call[2] }));

describe('a routine that keeps failing', () => {
  it('is turned off on the third failure in a row, with one alert and the reason in plain words', async () => {
    const alert = vi.fn(async () => undefined);
    setStreakAlert(alert);
    const routine = await makeRoutine();
    await runTimes(routine, failing('The mail app did not answer'), 2);
    expect(alert).not.toHaveBeenCalled();
    const [third] = await runTimes(routine, failing('The mail app did not answer'), 1);
    expect(third?.note).toContain('Turned off after 3 failures in a row');
    expect(alertsOf(alert)).toEqual([{ ticId, title: 'Overdue invoices', reason: 'The mail app did not answer' }]);
    const [after] = await listRoutines(ticId);
    expect(after).toMatchObject({ enabled: false, failures: 3, lastError: 'The mail app did not answer', nextAt: null });
    expect(after).not.toHaveProperty('alerted');
  });

  it('gives a plain reason when the run gave none, and says what threw when it threw', async () => {
    const alert = vi.fn(async () => undefined);
    setStreakAlert(alert);
    const routine = await makeRoutine();
    await runTimes(routine, failing(), 3);
    expect(alertsOf(alert)[0]?.reason).toBe('Tic could not finish it.');
    const thrown = await makeRoutine({ title: 'Thrown' });
    await runTimes(thrown, async () => { throw new Error('the model went quiet'); }, 3);
    expect(alertsOf(alert)[1]?.reason).toBe('the model went quiet');
  });

  it('does not alert again for the same streak, even when the switched-off routine is run and fails again', async () => {
    const alert = vi.fn(async () => undefined);
    setStreakAlert(alert);
    const routine = await makeRoutine();
    await runTimes(routine, failing('Down'), 3);
    const [fourth] = await runTimes(routine, failing('Down'), 1);
    expect(fourth?.outcome).toBe('failed');
    expect(alert).toHaveBeenCalledTimes(1);
    expect((await listRoutines(ticId))[0]?.failures).toBe(4);
  });

  it('starts a new streak after a run that works, and alerts again when that streak reaches three', async () => {
    const alert = vi.fn(async () => undefined);
    setStreakAlert(alert);
    const routine = await makeRoutine();
    await runTimes(routine, failing('Down'), 2);
    await runTimes(routine, working, 1);
    expect((await listRoutines(ticId))[0]).toMatchObject({ failures: 0, lastError: null });
    await runTimes(routine, failing('Down again'), 3);
    expect(alertsOf(alert).map((row) => row.reason)).toEqual(['Down again']);
  });

  it('starts a new streak when the person turns it back on', async () => {
    const alert = vi.fn(async () => undefined);
    setStreakAlert(alert);
    const routine = await makeRoutine();
    await runTimes(routine, failing('Down'), 3);
    await setRoutineEnabled(ticId, routine.id, true);
    await runTimes(routine, failing('Down'), 3);
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it('is not alerted while it has failed fewer than three times', async () => {
    const alert = vi.fn(async () => undefined);
    setStreakAlert(alert);
    const routine = await makeRoutine();
    await runTimes(routine, failing('Down'), 2);
    expect(alert).not.toHaveBeenCalled();
    expect((await listRoutines(ticId))[0]).toMatchObject({ enabled: true, failures: 2, lastError: 'Down' });
  });

  it('still turns off when the alert itself fails', async () => {
    setStreakAlert(async () => { throw new Error('no phone'); });
    const routine = await makeRoutine();
    await runTimes(routine, failing('Down'), 3);
    expect((await listRoutines(ticId))[0]?.enabled).toBe(false);
  });
});

describe('where a routine sends its result', () => {
  it('is saved with the routine and can be changed without moving its schedule', async () => {
    const routine = await makeRoutine({ channel: 'telegram' });
    expect((await listRoutines(ticId))[0]?.channel).toBe('telegram');
    const before = (await listRoutines(ticId))[0]?.nextAt;
    await setRoutineChannel(ticId, routine.id, 'email');
    const [after] = await listRoutines(ticId);
    expect(after).toMatchObject({ channel: 'email', nextAt: before });
  });

  it('refuses a channel that is not one of the choices, and a routine that is gone', async () => {
    const routine = await makeRoutine();
    await expect(setRoutineChannel(ticId, routine.id, 'carrier-pigeon' as never)).rejects.toThrow('Pick where the result goes.');
    await expect(setRoutineChannel(ticId, 'nope', 'app')).rejects.toThrow('That routine is gone.');
  });
});
