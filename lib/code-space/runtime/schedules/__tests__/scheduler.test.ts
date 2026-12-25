import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CATCH_UP_MS, armTimer, refreshScheduler, runScheduleNow, tick, waitForRuns, type SchedulerDeps } from '../scheduler';
import { addSchedule, findSchedule, readProjectSchedules, type ScheduleRecord } from '../store';
import type { Timing } from '../timing';

// Times are local Mac time, as the scheduler uses them. Fixed so the tests do not depend on the hour they run at.
const NOW = new Date(2026, 5, 10, 9, 0, 0).getTime();
const HOUR = 60 * 60_000;
const PROJECT = '/tmp/codoptic-schedule-project';

let stateDir = '';
let clock = NOW;
let started: Array<{ id: string }> = [];
let startResult: () => Promise<{ error?: string; stopped?: boolean }> = async () => ({});
let fingerprintValue = 'fp-1';

const deps = (): SchedulerDeps => ({
  now: () => clock,
  fingerprint: async () => fingerprintValue,
  startRun: async (record, onRunCreated) => {
    started.push({ id: record.id });
    onRunCreated(`run:${started.length}`);
    return startResult();
  },
});

async function schedule(overrides: Partial<Omit<ScheduleRecord, 'id'>> & { timing?: Timing } = {}, nextRunAt: number | null = NOW): Promise<ScheduleRecord> {
  const base: Omit<ScheduleRecord, 'id'> = {
    projectRoot: PROJECT,
    projectName: 'Demo',
    name: 'Nightly check',
    prompt: 'Run the tests and report',
    mode: 'code',
    autonomy: 'auto_safe_tools',
    providerId: 'freerouter',
    model: '',
    timing: { kind: 'daily', time: '09:00' },
    onlyWhenChanged: false,
    catchUp: false,
    enabled: true,
    createdAt: NOW - 24 * HOUR,
    updatedAt: NOW - 24 * HOUR,
    anchorAt: NOW - 24 * HOUR,
    nextRunAt,
  };
  return addSchedule({ ...base, ...overrides });
}

const current = async (id: string) => (await findSchedule(id))!;

beforeEach(() => {
  stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-schedule-state-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', stateDir);
  clock = NOW;
  started = [];
  startResult = async () => ({});
  fingerprintValue = 'fp-1';
});

afterEach(async () => {
  await waitForRuns();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(stateDir, { recursive: true, force: true });
});

describe('the scheduler fires a due schedule', () => {
  it('starts a due run once, records its run id, and moves the next due time on', async () => {
    const record = await schedule();
    await tick(deps());
    await waitForRuns();
    expect(started.map((s) => s.id)).toEqual([record.id]);
    const after = await current(record.id);
    expect(after.lastResult).toBe('finished');
    expect(after.lastRunId).toBe('run:1');
    expect(after.activeOwner).toBeUndefined();
    expect(after.nextRunAt).toBe(new Date(2026, 5, 11, 9, 0).getTime());
  });

  it('does not start the same occurrence twice when ticks overlap, as two servers would', async () => {
    const record = await schedule();
    await Promise.all([tick(deps()), tick(deps())]);
    await waitForRuns();
    expect(started.filter((s) => s.id === record.id)).toHaveLength(1);
  });

  it('skips a due time while the last run is still going, and never runs it twice at once', async () => {
    const record = await schedule({ activeOwner: `${process.pid}:still-going`, activeSince: NOW - HOUR, lastResult: 'running' });
    await tick(deps());
    await waitForRuns();
    expect(started).toHaveLength(0);
    const after = await current(record.id);
    expect(after.lastResult).toBe('skipped');
    expect(after.lastMessage).toMatch(/still going/);
    expect(after.activeOwner).toBe(`${process.pid}:still-going`);
    expect(after.nextRunAt).toBe(new Date(2026, 5, 11, 9, 0).getTime());
  });

  it('takes over a claim left by a process that no longer exists', async () => {
    const record = await schedule({ activeOwner: '2147483646:dead', activeSince: NOW - HOUR, lastResult: 'running' });
    await tick(deps());
    await waitForRuns();
    expect(started.map((s) => s.id)).toEqual([record.id]);
    expect((await current(record.id)).activeOwner).toBeUndefined();
  });

  it('records a failure to start, with the message', async () => {
    const record = await schedule();
    startResult = async () => ({ error: 'The model could not be reached.' });
    await tick(deps());
    await waitForRuns();
    const after = await current(record.id);
    expect(after.lastResult).toBe('failed');
    expect(after.lastMessage).toBe('The model could not be reached.');
  });

  it('records a run a person stopped as stopped, not finished', async () => {
    const record = await schedule();
    startResult = async () => ({ stopped: true });
    await tick(deps());
    await waitForRuns();
    expect((await current(record.id)).lastResult).toBe('stopped');
  });

  it('records a run that throws as failed and still clears its claim', async () => {
    const record = await schedule();
    const throwing: SchedulerDeps = { ...deps(), startRun: async () => { throw new Error('disk full'); } };
    await tick(throwing);
    await waitForRuns();
    const after = await current(record.id);
    expect(after.lastResult).toBe('failed');
    expect(after.lastMessage).toBe('disk full');
    expect(after.activeOwner).toBeUndefined();
  });

  it('turns a one-off off once it has run', async () => {
    const record = await schedule({ timing: { kind: 'once', at: '2026-06-10T09:00' } });
    await tick(deps());
    await waitForRuns();
    const after = await current(record.id);
    expect(started).toHaveLength(1);
    expect(after.enabled).toBe(false);
    expect(after.nextRunAt).toBeNull();
  });
});

describe('missed runs', () => {
  it('marks a run missed when it was due while the server was off and catch-up is off', async () => {
    const record = await schedule({}, NOW - 3 * HOUR);
    await tick(deps());
    await waitForRuns();
    expect(started).toHaveLength(0);
    const after = await current(record.id);
    expect(after.lastResult).toBe('missed');
    expect(after.nextRunAt).toBe(new Date(2026, 5, 11, 9, 0).getTime());
  });

  it('runs once at start when catch-up is on and the run was due within the last 24 hours', async () => {
    const record = await schedule({ catchUp: true }, NOW - 3 * HOUR);
    await tick(deps());
    await waitForRuns();
    expect(started.map((s) => s.id)).toEqual([record.id]);
    // The backlog is not replayed: the next due time is the next future occurrence, not another run.
    await tick(deps());
    await waitForRuns();
    expect(started).toHaveLength(1);
  });

  it('marks a run missed, even with catch-up on, when it was due more than 24 hours ago', async () => {
    const record = await schedule({ catchUp: true }, NOW - CATCH_UP_MS - HOUR);
    await tick(deps());
    await waitForRuns();
    expect(started).toHaveLength(0);
    expect((await current(record.id)).lastResult).toBe('missed');
  });

  it('marks a late one-off missed and switches it off', async () => {
    const record = await schedule({ timing: { kind: 'once', at: '2026-06-10T06:00' } }, NOW - 3 * HOUR);
    await tick(deps());
    const after = await current(record.id);
    expect(after.lastResult).toBe('missed');
    expect(after.enabled).toBe(false);
  });
});

describe('only when files changed', () => {
  it('does not start a run when nothing changed since the last one', async () => {
    const record = await schedule({ onlyWhenChanged: true, lastFingerprint: 'fp-1' });
    await tick(deps());
    await waitForRuns();
    expect(started).toHaveLength(0);
    const after = await current(record.id);
    expect(after.lastResult).toBe('unchanged');
    expect(after.nextRunAt).toBe(new Date(2026, 5, 11, 9, 0).getTime());
  });

  it('starts a run when files changed, and remembers the fingerprint it ran on', async () => {
    const record = await schedule({ onlyWhenChanged: true, lastFingerprint: 'fp-0' });
    fingerprintValue = 'fp-2';
    await tick(deps());
    await waitForRuns();
    expect(started).toHaveLength(1);
    expect((await current(record.id)).lastFingerprint).toBe('fp-2');
  });
});

describe('a person runs a schedule now', () => {
  it('refuses an unknown schedule', async () => {
    const result = await runScheduleNow('no-such-id', deps());
    expect(result).toEqual({ ok: false, status: 404, error: expect.stringMatching(/does not exist/) });
  });

  it('refuses while the schedule is already running', async () => {
    const record = await schedule({ activeOwner: `${process.pid}:busy`, activeSince: NOW, lastResult: 'running' });
    const result = await runScheduleNow(record.id, deps());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(409);
    expect(started).toHaveLength(0);
  });

  it('starts the run regardless of its timing and records the run id', async () => {
    const record = await schedule({ onlyWhenChanged: true, lastFingerprint: 'fp-1' });
    const result = await runScheduleNow(record.id, deps());
    expect(result).toEqual({ ok: true });
    await waitForRuns();
    expect(started.map((s) => s.id)).toEqual([record.id]);
    const after = await current(record.id);
    expect(after.lastRunId).toBe('run:1');
    expect(after.lastResult).toBe('finished');
  });
});

describe('the timer', () => {
  it('sleeps to the next due time, runs it, and arms the timer for the one after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clock = NOW;
    const record = await schedule({}, NOW + 60_000);
    await armTimer(deps());
    expect(started).toHaveLength(0);
    clock = NOW + 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    // The tick reads the schedule files for real, so wait on what it leaves behind, not on the fake clock.
    await vi.waitFor(() => expect(started.map((s) => s.id)).toEqual([record.id]));
    await waitForRuns();
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  });

  it('arms no timer when nothing is enabled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await schedule({ enabled: false }, null);
    await armTimer(deps());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps only one timer armed when it is refreshed often', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await schedule({}, NOW + 60_000);
    await refreshScheduler(deps());
    await refreshScheduler(deps());
    await refreshScheduler(deps());
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe('the store keeps the schedule file per project, without keys', () => {
  it('reads back what was written, under the project state folder', async () => {
    await schedule();
    const records = await readProjectSchedules(PROJECT);
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records[0])).not.toMatch(/apiKey/);
  });
});
