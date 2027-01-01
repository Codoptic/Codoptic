/** Routines that missed their time or were stopped by the token limit are said once; a late reminder says when it was due. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSettings } from '../settings';
import { queuedSlowNote, runRoutine, scheduleSlowQueueNote } from '../service';
import { firstTic, readThread, ticFolder, updateState } from '../store';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readRoutineHistory, setRoutineHooks, settleRoutineRuns, startTicScheduler, syncBuiltInRoutines, type RunRoutine } from '../routines';
import type { Routine } from '../types';
import { useStateDir } from './adversary-harness';

const pushed = vi.hoisted(() => [] as Array<{ title: string; body: string; tag: string; kind?: string }>);
vi.mock('@/lib/remote/push', () => ({
  phoneState: vi.fn(async () => 'on'),
  pushToPhones: vi.fn(async (note: { title: string; body: string; tag: string }, kind?: string) => {
    pushed.push({ title: note.title, body: note.body, tag: note.tag, kind });
    return 1;
  }),
}));

useStateDir();

const MINUTE = 60_000;
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

let ticId: string;
let stop: (() => void) | null;

beforeEach(async () => {
  pushed.length = 0;
  stop = null;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(at(2026, 6, 9, 8, 0));
  ticId = (await firstTic()).id;
});

afterEach(async () => {
  stop?.();
  await settleRoutineRuns();
  vi.useRealTimers();
});

async function advance(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= MINUTE) {
    await vi.advanceTimersByTimeAsync(Math.min(MINUTE, left));
    await settleRoutineRuns();
  }
}

const ok: RunRoutine = async () => ({ outcome: 'ran' });

describe('a brief missed while the Mac slept', () => {
  it('is pushed once with its due time and how to run it now, and never again for that slot', async () => {
    await saveSettings(ticId, { briefAt: '09:00', quiet: null });
    await syncBuiltInRoutines(ticId);
    vi.setSystemTime(at(2026, 6, 9, 12, 30));
    const spy = vi.fn(ok);
    stop = await startTicScheduler(spy);
    await settleRoutineRuns();
    expect(spy).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['missed']);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.title).toBe('Morning brief did not run');
    expect(pushed[0]!.body).toContain('It was due 09:00');
    expect(pushed[0]!.body).toContain('Run it now from Routines');
    await advance(3 * 60 * MINUTE);
    expect(pushed).toHaveLength(1);
  });
});

describe('a late reminder', () => {
  const reminder = (occurrence: number): Routine => ({ id: 'r_bill', kind: 'reminder', title: 'Reminder', instruction: 'Pay the power bill', timing: { kind: 'every', minutes: 60 }, enabled: true, createdAt: 0, nextAt: null, failures: 0, occurrence });

  it('that runs hours late says when it was due, in the chat and on the phone', async () => {
    vi.setSystemTime(at(2026, 6, 9, 17, 0));
    await runRoutine(ticId, reminder(at(2026, 6, 9, 9, 0)));
    expect((await readThread(ticId)).find((entry) => entry.text.startsWith('Reminder:'))?.text).toBe('Reminder: Pay the power bill (was due 09:00)');
    expect(pushed.at(-1)?.body).toBe('Pay the power bill (was due 09:00)');
  });

  it('that runs on time is worded as before', async () => {
    vi.setSystemTime(at(2026, 6, 9, 9, 2));
    await runRoutine(ticId, reminder(at(2026, 6, 9, 9, 0)));
    expect((await readThread(ticId)).find((entry) => entry.text.startsWith('Reminder:'))?.text).toBe('Reminder: Pay the power bill');
    expect(pushed.at(-1)?.body).toBe('Pay the power bill');
  });
});

describe('the daily token limit at a routine’s time', () => {
  it('holds the brief, and runs it once the count resets', async () => {
    let limited = true;
    setRoutineHooks({ tick: async () => undefined, missed: async () => undefined, limited: async () => limited });
    await saveSettings(ticId, { briefAt: '09:00', quiet: null });
    await syncBuiltInRoutines(ticId);
    vi.setSystemTime(at(2026, 6, 9, 9, 0));
    const spy = vi.fn(ok);
    stop = await startTicScheduler(spy);
    await settleRoutineRuns();
    expect(spy).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['held']);
    limited = false;
    await advance(2 * MINUTE);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['ran', 'held']);
  });
});

describe('the limit reached part way through a turn', () => {
  it('tells the turn’s owner so the run is held, not counted as a finished brief', async () => {
    const { runTic } = await import('../loop');
    const { saveSettings: save } = await import('../settings');
    const { clock, scripted, turn } = await import('./adversary-harness');
    await save(ticId, { dailyTokens: 5000 });
    const t = clock();
    const limited = vi.fn();
    const model = scripted([turn('should not run')]);
    const reply = await runTic(ticId, { text: 'brief me', via: 'routine' }, { tools: [], model: model.model, now: t.now, tokensToday: () => 5000, onTokenLimit: limited });
    expect(limited).toHaveBeenCalledWith(ticId);
    expect(reply?.text).toContain('midnight');
  });
});

describe('a message that waits behind a slow reply', () => {
  it('gets one plain note after a minute while it is still queued, and none once it has run', async () => {
    await updateState(ticId, (state) => {
      state.queue = [{ id: 'q_wait', text: 'Also check my mail', at: Date.now(), via: 'phone' }];
    });
    scheduleSlowQueueNote(ticId, 'q_wait');
    await vi.advanceTimersByTimeAsync(MINUTE - 1);
    expect((await readThread(ticId)).some((entry) => entry.text === queuedSlowNote(false))).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(async () => expect((await readThread(ticId)).filter((entry) => entry.text === queuedSlowNote(false))).toHaveLength(1));

    scheduleSlowQueueNote(ticId, 'q_ran');
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect((await readThread(ticId)).filter((entry) => entry.text === queuedSlowNote(false))).toHaveLength(1);
  });
});

describe('a slot held by the token limit, once the count resets', () => {
  it('is skipped, with its next run named, when its day has passed, and is not run by itself the next day', async () => {
    let limited = true;
    setRoutineHooks({ tick: async () => undefined, missed: notifyMissed, limited: async () => limited });
    await saveSettings(ticId, { briefAt: '09:00', quiet: null });
    await syncBuiltInRoutines(ticId);
    vi.setSystemTime(at(2026, 6, 9, 9, 0));
    const spy = vi.fn(ok);
    stop = await startTicScheduler(spy);
    await settleRoutineRuns();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toEqual(['held']);
    limited = false;
    vi.setSystemTime(at(2026, 6, 10, 7, 30));
    await advance(MINUTE);
    expect(spy).not.toHaveBeenCalled();
    expect((await readRoutineHistory(ticId))[0]!.outcome).toBe('skipped');
    expect(pushed.at(-1)?.title).toBe('Morning brief did not run');
  });

  it('is replaced by a newer slot of the same routine that is due, so only the newer one runs', async () => {
    let limited = true;
    setRoutineHooks({ tick: async () => undefined, missed: notifyMissed, limited: async () => limited });
    const recordFile = path.join(ticFolder(ticId), 'routines.json');
    mkdirSync(ticFolder(ticId), { recursive: true });
    writeFileSync(recordFile, JSON.stringify([{ id: 'r_hourly', kind: 'routine', title: 'Hourly check', instruction: 'Look at the list', timing: { kind: 'every', minutes: 60 }, enabled: true, createdAt: at(2026, 6, 9, 9, 0), nextAt: at(2026, 6, 9, 9, 0), failures: 0, heldFor: null }]));
    vi.setSystemTime(at(2026, 6, 9, 9, 0));
    const spy = vi.fn(ok);
    stop = await startTicScheduler(spy);
    await settleRoutineRuns();
    expect(spy).not.toHaveBeenCalled();
    // The count stays reset-less for an hour: by 10:00 the newer slot is due, so it replaces the old one when the count resets.
    await advance(60 * MINUTE);
    expect(spy).not.toHaveBeenCalled();
    limited = false;
    await advance(10 * MINUTE);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1]).toMatchObject({ id: 'r_hourly', occurrence: at(2026, 6, 9, 10, 0) });
  });
});

/** The missed hook of the real service, for the scheduler tests that need it. */
async function notifyMissed(_ticId: string, items: Array<{ title: string; due: number }>): Promise<void> {
  pushed.push({ title: `${items[0]!.title} did not run`, body: '', tag: 'test', kind: 'done' });
}

describe('the note for a message that waited behind a reply', () => {
  it('says the reply is still being worked on, and adds the local words only when a model on this Mac answers', () => {
    expect(queuedSlowNote(false)).toBe('Tic is still working on your earlier message.');
    expect(queuedSlowNote(true)).toContain('on this Mac');
    expect(queuedSlowNote(false)).not.toContain('slow');
  });
});
