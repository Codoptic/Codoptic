import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAILURE_ALERT_STREAK, UNREACHABLE_RETRY_WAITS_MS, scheduledRunRequest, tick, waitForRuns, type SchedulerDeps, type ScheduledRunEnd } from '../scheduler';
import { addSchedule, findSchedule, type ScheduleRecord } from '../store';
import { resetPauseForTests, setPaused } from '../../pauseSwitch';

const NOW = new Date(2026, 5, 10, 9, 0, 0).getTime();
const MINUTE = 60_000;
const PROJECT = '/tmp/codoptic-schedule-retry-project';

let stateDir = '';
let clock = NOW;
let outcome: ScheduledRunEnd = {};
let started = 0;
const alerts: Array<{ streak: number; name: string }> = [];

const deps = (): SchedulerDeps => ({
  now: () => clock,
  fingerprint: async () => 'fp',
  startRun: async (_record, onRunCreated) => {
    started += 1;
    onRunCreated(`run:${started}`);
    return outcome;
  },
  alertFailing: async (failing) => {
    alerts.push({ streak: failing.streak, name: failing.name });
  },
});

async function dailySchedule(name = 'Nightly check'): Promise<ScheduleRecord> {
  return addSchedule({
    projectRoot: PROJECT,
    projectName: 'Demo',
    name,
    prompt: 'Run the tests and report',
    mode: 'code',
    autonomy: 'auto_safe_tools',
    providerId: 'freerouter',
    model: '',
    timing: { kind: 'daily', time: '09:00' },
    onlyWhenChanged: false,
    catchUp: false,
    enabled: true,
    createdAt: NOW,
    updatedAt: NOW,
    anchorAt: NOW,
    nextRunAt: NOW,
  });
}

/** Runs the schedule's next due occurrence, at the time it is due. */
async function runDue(id: string) {
  const record = await findSchedule(id);
  clock = record?.nextRunAt ?? clock;
  await tick(deps());
  await waitForRuns();
  return findSchedule(id);
}

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-schedule-retry-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', stateDir);
  clock = NOW;
  outcome = {};
  started = 0;
  alerts.length = 0;
  resetPauseForTests();
});

afterEach(() => {
  setPaused(false);
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
});

describe('scheduled runs that cannot reach a model', () => {
  it('tries again after a growing wait when no model was reached and no tool ran', async () => {
    const id = (await dailySchedule()).id;
    outcome = { error: 'The connection failed.', unreachable: true, toolsRan: false };
    let record = await runDue(id);
    expect(record?.retryAttempt).toBe(1);
    expect(record?.nextRunAt).toBe(clock + UNREACHABLE_RETRY_WAITS_MS[0]!);
    expect(record?.lastMessage).toMatch(/try again at .* \(try 1 of 3\)/);

    record = await runDue(id);
    expect(record?.retryAttempt).toBe(2);
    expect(record?.nextRunAt).toBe(clock + UNREACHABLE_RETRY_WAITS_MS[1]!);
  });

  it('is not tried again when a tool ran first, because it may have already changed something', async () => {
    const id = (await dailySchedule()).id;
    outcome = { error: 'The connection failed.', unreachable: true, toolsRan: true };
    const record = await runDue(id);
    expect(record?.retryAttempt).toBe(0);
    expect(record?.failureStreak).toBe(1);
  });

  it('keeps a one-off schedule on for its retry, which a claim would otherwise switch off', async () => {
    const once = await addSchedule({
      projectRoot: PROJECT, projectName: 'Demo', name: 'Once', prompt: 'Check it', mode: 'code', autonomy: 'auto_safe_tools',
      providerId: 'freerouter', model: '', timing: { kind: 'once', at: '2026-06-10T09:00' }, onlyWhenChanged: false, catchUp: false, enabled: true,
      createdAt: NOW, updatedAt: NOW, anchorAt: NOW, nextRunAt: NOW,
    });
    outcome = { error: 'The connection failed.', unreachable: true, toolsRan: false };
    const record = await runDue(once.id);
    expect(record?.enabled).toBe(true);
    expect(record?.retryAttempt).toBe(1);
  });

  it('raises one alert after three failed occurrences in a row, and notes it on the schedule', async () => {
    const id = (await dailySchedule()).id;
    outcome = { error: 'The project could not be read.' };
    let record: ScheduleRecord | null = null;
    for (let day = 0; day < FAILURE_ALERT_STREAK + 1; day += 1) record = await runDue(id);
    expect(alerts).toEqual([{ streak: FAILURE_ALERT_STREAK, name: 'Nightly check' }]);
    expect(record?.failureStreak).toBe(FAILURE_ALERT_STREAK + 1);
    expect(record?.lastMessage).toMatch(/failed 4 runs in a row/);
  });

  it('clears the streak when a run finishes, so the next run of failures alerts again', async () => {
    const id = (await dailySchedule()).id;
    outcome = { error: 'boom' };
    for (let day = 0; day < FAILURE_ALERT_STREAK; day += 1) await runDue(id);
    outcome = {};
    expect((await runDue(id))?.failureStreak).toBe(0);
    outcome = { error: 'boom' };
    for (let day = 0; day < FAILURE_ALERT_STREAK; day += 1) await runDue(id);
    expect(alerts).toHaveLength(2);
  });
});

describe('Pause all and scheduled runs', () => {
  it('starts nothing while Pause all is on', async () => {
    await dailySchedule();
    setPaused(true, clock);
    await tick(deps());
    await waitForRuns();
    expect(started).toBe(0);
  });

  it('runs a schedule that fell due during a pause once the switch is off, rather than marking it missed', async () => {
    const id = (await dailySchedule()).id;
    clock = NOW + 3 * 60 * MINUTE;
    setPaused(false, NOW + 3 * 60 * MINUTE - 1_000);
    await tick(deps());
    await waitForRuns();
    expect(started).toBe(1);
    expect((await findSchedule(id))?.lastResult).not.toBe('missed');
  });
});

describe('the run a schedule starts', () => {
  it('is marked unattended on its request, not inferred from its session id', () => {
    const record = { id: 'abc', projectRoot: PROJECT, projectName: 'Demo', name: 'N', prompt: 'Run it', mode: 'code', autonomy: 'auto_safe_tools', providerId: 'freerouter', model: '' } as unknown as ScheduleRecord;
    const request = scheduledRunRequest(record, NOW);
    expect(request.unattended).toBe(true);
    expect(request.sessionId).not.toMatch(/unattended/);
  });
});
