/** Missed briefs and check-ins run once on waking when the miss is recent; the brief names its three parts. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSettings } from '../settings';
import { firstTic } from '../store';
import { readRoutineHistory, settleRoutineRuns, startTicScheduler, syncBuiltInRoutines, type RunRoutine } from '../routines';
import type { Routine } from '../types';

const MINUTE = 60_000;
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

let dir: string;
let ticId: string;
let stop: (() => void) | null;
const savedDir = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-catchup-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(at(2026, 6, 9, 8, 0));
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

const ok: RunRoutine = async () => ({ outcome: 'ran' });

async function storedRoutines(): Promise<Routine[]> {
  return JSON.parse(await readFile(path.join(dir, 'tic', ticId, 'routines.json'), 'utf8')) as Routine[];
}

/** A brief at 09:00 set on 9 June, with the Mac asleep from then until `wake`. */
async function sleepThroughBrief(wake: number, run: RunRoutine = ok) {
  await saveSettings(ticId, { briefAt: '09:00', quiet: null });
  await syncBuiltInRoutines(ticId);
  vi.setSystemTime(wake);
  const spy = vi.fn(run);
  stop = await startTicScheduler(spy);
  await settleRoutineRuns();
  return spy;
}

describe('a brief missed while the Mac slept', () => {
  it('runs once on waking the same day before noon, and never again for that slot', async () => {
    const spy = await sleepThroughBrief(at(2026, 6, 9, 10, 30));
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['ran']);
    await advance(3 * 60 * MINUTE);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('is recorded as missed when the Mac wakes after noon the same day', async () => {
    const spy = await sleepThroughBrief(at(2026, 6, 9, 12, 30));
    expect(spy).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['missed']);
  });

  it('is recorded as missed when the Mac wakes on a later day', async () => {
    const spy = await sleepThroughBrief(at(2026, 6, 10, 8, 0));
    expect(spy).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['missed']);
  });

  it('runs on time when the slot is reached while the Mac is awake, even after noon', async () => {
    await saveSettings(ticId, { briefAt: '12:30', quiet: null });
    await syncBuiltInRoutines(ticId);
    const spy = vi.fn(ok);
    stop = await startTicScheduler(spy);
    await settleRoutineRuns();
    await advance(4 * 60 * MINUTE + 30 * MINUTE);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('a check-in missed while the Mac slept', () => {
  it('is not caught up on a later day', async () => {
    await saveSettings(ticId, { checkin: { everyMinutes: 60, from: '00:00', to: '23:59' }, quiet: null });
    await syncBuiltInRoutines(ticId);
    vi.setSystemTime(at(2026, 6, 9, 9, 0));
    vi.setSystemTime(at(2026, 6, 10, 9, 30));
    const spy = vi.fn(ok);
    stop = await startTicScheduler(spy);
    await settleRoutineRuns();
    expect(spy).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['missed']);
  });
});

describe('the morning brief wording', () => {
  it('asks for three short parts in order, using only what the tools show', async () => {
    await saveSettings(ticId, { briefAt: '07:30', watches: ['invoices'], quiet: null });
    await syncBuiltInRoutines(ticId);
    const brief = (await storedRoutines()).find((item) => item.kind === 'brief');
    const words = brief?.instruction ?? '';
    const needs = words.indexOf('What needs you');
    const done = words.indexOf('What was done since yesterday');
    const today = words.indexOf('What is coming today');
    expect(needs).toBeGreaterThan(-1);
    expect(done).toBeGreaterThan(needs);
    expect(today).toBeGreaterThan(done);
    expect(words).toContain('Invent nothing');
    expect(words).toContain('invoices');
  });

  it('leaves news out when no watches are set', async () => {
    await saveSettings(ticId, { briefAt: '07:30', watches: [], quiet: null });
    await syncBuiltInRoutines(ticId);
    const brief = (await storedRoutines()).find((item) => item.kind === 'brief');
    expect(brief?.instruction).toContain('none set, so leave the news out');
  });
});
