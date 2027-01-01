/**
 * Round two of W4: the same route at any hour for what must not be missed, the morning's order, a routine held by the token limit,
 * an outage's ten minutes, a repeat that moves on, and the queued note's chat send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { notify, queuedSlowNote, scheduleSlowQueueNote } from '../service';
import { saveSettings } from '../settings';
import { firstTic, readThread, ticFolder, updateState } from '../store';
import { heldCount, holdForMorning, sendMorning, type MorningDelivery } from '../morning';
import { noteChannelState, setOutageAlert } from '../channels/outage';
import { readRoutineHistory, setRoutineHooks, settleRoutineRuns, startTicScheduler, type RunRoutine } from '../routines';
import { REPEAT_STOPPED, RepeatCalls } from '../repeatCalls';
import { runTic } from '../loop';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { call, clock, makeTool, Run, scripted as scriptedModel, turn, useStateDir } from './adversary-harness';

const phone = vi.hoisted(() => ({ state: 'none' as 'none' | 'off' | 'on', sent: 1 }));
const pushed = vi.hoisted(() => [] as Array<{ title: string; body: string; tag: string; kind?: string }>);
vi.mock('@/lib/remote/push', () => ({
  phoneState: vi.fn(async () => phone.state),
  pushToPhones: vi.fn(async (note: { title: string; body: string; tag: string }, kind?: string) => {
    // As the real push: a phone whose switch for this kind is off gets nothing.
    if (phone.state === 'off') return 0;
    pushed.push({ title: note.title, body: note.body, tag: note.tag, kind });
    return phone.sent;
  }),
}));

const telegram = vi.hoisted(() => [] as string[]);
vi.mock('../channels/telegram', () => ({
  sendToOwner: vi.fn(async (_ticId: string, text: string) => {
    telegram.push(text);
    return true;
  }),
}));

vi.mock('@/lib/code-space/runtime/atomicWrite', async (original) => {
  const real = await original<typeof import('@/lib/code-space/runtime/atomicWrite')>();
  return { ...real, writeFileAtomic: vi.fn(real.writeFileAtomic) };
});

useStateDir();

const MINUTE = 60_000;
const at = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const NOON = at(2026, 6, 9, 12, 0);

let ticId: string;

beforeEach(async () => {
  pushed.length = 0;
  telegram.length = 0;
  phone.state = 'none';
  phone.sent = 1;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(NOON);
  ticId = (await firstTic()).id;
  await saveSettings(ticId, { quiet: null, telegram: { on: true, chatId: 1 } } as never);
});

afterEach(async () => {
  vi.useRealTimers();
  await settleRoutineRuns();
});

const texts = async () => (await readThread(ticId)).map((entry) => entry.text);

describe('what must not be missed reaches the person at any hour', () => {
  it('a routine missed in the day, with no phone, is written in the chat and goes to the chat channel', async () => {
    await notify(ticId, 'Brief did not run', 'It was due 09:00. The Mac was asleep or off.', 'routine', { hold: true, alertKind: 'done' });
    expect(await texts()).toContain('Brief did not run: It was due 09:00. The Mac was asleep or off.');
    expect(telegram).toHaveLength(1);
    expect(pushed).toHaveLength(0);
  });

  it('an approval in the day goes to the phone, with no second note beside its card', async () => {
    phone.state = 'on';
    await notify(ticId, 'Waiting for your yes', 'Send to Sam: Thanks', 'approval', { approvalId: 'appr_1' });
    expect(pushed).toEqual([expect.objectContaining({ title: 'Waiting for your yes', kind: 'needs' })]);
    expect((await texts()).filter((text) => text.includes('Waiting for your yes'))).toHaveLength(0);
  });

  it('a paired phone whose switch is off gets nothing for an approval, and never Telegram', async () => {
    phone.state = 'off';
    await notify(ticId, 'Waiting for your yes', 'Send to Sam: Thanks', 'approval', { approvalId: 'appr_2' });
    expect(pushed).toHaveLength(0);
    expect(telegram).toHaveLength(0);
    expect((await texts()).filter((text) => text.includes('Waiting for your yes'))).toHaveLength(0);
  });
});

describe('the morning', () => {
  const delivery = (phoneCalls: string[], failNote = false): MorningDelivery => ({
    routine: async () => false,
    phoneState: async () => 'on',
    phone: async (line) => {
      phoneCalls.push(line.title);
      return true;
    },
    channels: async () => false,
    inApp: async () => {
      if (failNote) throw new Error('disk full');
    },
  });

  it('when the note in the app cannot be written nothing is pushed, and the item is sent once on the next pass', async () => {
    await holdForMorning(ticId, { title: 'Brief did not run', body: 'It was due 09:00.', alertKind: 'done' });
    const calls: string[] = [];
    await sendMorning(ticId, NOON, false, delivery(calls, true));
    expect(calls).toEqual([]);
    expect(await heldCount(ticId)).toBe(1);
    await sendMorning(ticId, NOON, false, delivery(calls));
    await sendMorning(ticId, NOON, false, delivery(calls));
    expect(calls).toEqual(['Brief did not run']);
    expect(await heldCount(ticId)).toBe(0);
  });
});

describe('a routine held by the token limit', () => {
  const recordFile = () => path.join(ticFolder(ticId), 'routines.json');
  const writeRecord = (timing: Record<string, unknown>, due: number) => {
    mkdirSync(ticFolder(ticId), { recursive: true });
    writeFileSync(recordFile(), JSON.stringify([{ id: 'r_held', kind: 'routine', title: 'Weekly review', instruction: 'Review the week', timing, enabled: true, createdAt: at(2026, 6, 1, 9, 0), nextAt: due, failures: 0, heldFor: due, heldLimit: true }]));
  };

  it('a weekly slot held by the limit runs after the reset, since its next run is a week away', async () => {
    const tuesday = at(2026, 6, 9, 9, 0);
    const day = new Date(tuesday).getDay();
    writeRecord({ kind: 'weekly', day, time: '09:00' }, tuesday);
    setRoutineHooks({ tick: async () => undefined, missed: async () => undefined, limited: async () => false });
    await saveSettings(ticId, { quiet: null });
    vi.setSystemTime(at(2026, 6, 10, 7, 30));
    const spy = vi.fn<RunRoutine>(async () => ({ outcome: 'ran' }));
    const stop = await startTicScheduler(spy);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await settleRoutineRuns();
    stop();
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).not.toContain('missed');
  });

  it('a daily slot held by yesterday’s limit is skipped, and the note names the next run', async () => {
    const due = at(2026, 6, 9, 9, 0);
    writeRecord({ kind: 'daily', time: '09:00' }, due);
    const notes: string[] = [];
    setRoutineHooks({ tick: async () => undefined, missed: async (_id, items) => void notes.push(...items.map((item) => item.note)), limited: async () => false });
    vi.setSystemTime(at(2026, 6, 10, 7, 30));
    const stop = await startTicScheduler(vi.fn<RunRoutine>(async () => ({ outcome: 'ran' })));
    await vi.advanceTimersByTimeAsync(MINUTE);
    await settleRoutineRuns();
    stop();
    expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toContain('skipped');
    expect(notes).toEqual([expect.stringMatching(/^Skipped: yesterday's token limit was reached\. Next run: .+ 09:00\.$/)]);
  });
});

describe('a chat channel that breaks', () => {
  it('is told once it has been down for ten minutes, even when it came back only a minute before', async () => {
    const alerts: string[] = [];
    setOutageAlert(async (alert) => void alerts.push(alert.body));
    const t0 = NOON;
    await noteChannelState(ticId, 'telegram', 'bad_token', 'Token refused', t0);
    expect(alerts).toHaveLength(1);
    await noteChannelState(ticId, 'telegram', 'running', undefined, t0 + MINUTE);
    await noteChannelState(ticId, 'telegram', 'bad_token', 'Token refused', t0 + 2 * MINUTE);
    expect(alerts).toHaveLength(1);
    await noteChannelState(ticId, 'telegram', 'bad_token', 'Token refused', t0 + 13 * MINUTE);
    expect(alerts).toHaveLength(2);
  });

  it('writes its record only when the state changes, not on every poll that says it is running', async () => {
    await noteChannelState(ticId, 'slack', 'bad_token', 'Gone', NOON);
    await noteChannelState(ticId, 'slack', 'running', undefined, NOON + MINUTE);
    const file = path.join(ticFolder(ticId), 'channel-told.json');
    const past = new Date(2000, 0, 1);
    utimesSync(file, past, past);
    await noteChannelState(ticId, 'slack', 'running', undefined, NOON + 2 * MINUTE);
    expect(statSync(file).mtimeMs).toBe(past.getTime());
  });

  it('a record that cannot be written does not reject: the next change tries again', async () => {
    vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    await expect(noteChannelState(ticId, 'whatsapp', 'bad_token', 'Gone', NOON)).resolves.toBeUndefined();
  });
});

describe('a call that moves on is not stopped', () => {
  const scripted = (name: string, results: string[], runs: Run[]) => {
    let next = 0;
    return makeTool(name, 'read', runs, { outcome: () => ({ text: results[Math.min(next++, results.length - 1)]! }) });
  };
  const calls = (name: string, input: Record<string, unknown>, count: number) =>
    Array.from({ length: count }, (_, index) => turn('', [call(`c${index}`, name, input)]));

  it('a status that still says running, and a key press whose page is unchanged, go on past the third', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [
      scripted('research_status', ['Still running.', 'Still running.', 'Still running.', 'Still running.'], runs),
      scripted('browse_key', ['Pressed Down. No change.', 'Pressed Down. No change.', 'Pressed Down. No change.', 'Pressed Down. No change.'], runs),
    ];
    const model = scriptedModel([...calls('research_status', { id: 'r1' }, 4), ...calls('browse_key', { key: 'Down' }, 4), turn('Done.')]);
    await runTic(id, { text: 'check the report', via: 'phone' }, { tools, model: model.model, now: clock().now });
    expect(runs).toHaveLength(8);
    expect((await readThread(id)).map((entry) => entry.text)).not.toContain(REPEAT_STOPPED);
  });

  it('the stop text does not say "third time", since it is refused on the fourth call', () => {
    expect(REPEAT_STOPPED).not.toContain('third time');
  });

  it('a call approved in between breaks a row of the same call', () => {
    const guard = new RepeatCalls();
    guard.note('file_read', { path: 'a.md' }, 'Same.');
    guard.note('file_read', { path: 'a.md' }, 'Same.');
    guard.note('file_read', { path: 'a.md' }, 'Same.');
    expect(guard.blocked('file_read', { path: 'a.md' })).toBe(true);
    guard.note('mail_send', { to: 'sam' }, 'Sent.');
    expect(guard.blocked('file_read', { path: 'a.md' })).toBe(false);
  });
});

describe('a queued note that came from a chat channel', () => {
  it('is sent back to that channel once, as well as written in the app', async () => {
    await updateState(ticId, (state) => {
      state.queue = [{ id: 'q_tg', text: 'Also check my mail', at: Date.now(), via: 'telegram' }];
    });
    scheduleSlowQueueNote(ticId, 'q_tg');
    await vi.advanceTimersByTimeAsync(MINUTE);
    await vi.waitFor(() => expect(telegram).toEqual([queuedSlowNote(false)]));
    expect(await texts()).toContain(queuedSlowNote(false));
  });
});

describe('a held slot judged by its routine’s rhythm', () => {
  const recordFile = () => path.join(ticFolder(ticId), 'routines.json');
  const TUESDAY = at(2026, 6, 9, 9, 0);
  const cases: Array<[string, Record<string, unknown>, number, number, 'skip' | 'run']> = [
    ['daily at 09:00', { kind: 'daily', time: '09:00' }, at(2026, 6, 9, 9, 0), at(2026, 6, 10, 7, 30), 'skip'],
    ['daily at 13:00, run after midnight', { kind: 'daily', time: '13:00' }, at(2026, 6, 9, 13, 0), at(2026, 6, 10, 0, 2), 'skip'],
    ['daily at 18:00, run after midnight', { kind: 'daily', time: '18:00' }, at(2026, 6, 9, 18, 0), at(2026, 6, 10, 0, 2), 'skip'],
    ['daily at 23:30, run after midnight', { kind: 'daily', time: '23:30' }, at(2026, 6, 9, 23, 30), at(2026, 6, 10, 0, 2), 'skip'],
    ['weekdays, held on a Tuesday', { kind: 'weekdays', time: '09:00' }, TUESDAY, at(2026, 6, 10, 7, 30), 'skip'],
    ['weekdays, held on a Friday', { kind: 'weekdays', time: '09:00' }, at(2026, 6, 12, 9, 0), at(2026, 6, 13, 7, 30), 'run'],
    ['weekly on a Tuesday', { kind: 'weekly', day: new Date(TUESDAY).getDay(), time: '09:00' }, TUESDAY, at(2026, 6, 10, 7, 30), 'run'],
    ['every 7 days', { kind: 'every', minutes: 7 * 24 * 60 }, TUESDAY, at(2026, 6, 10, 7, 30), 'run'],
  ];
  it.each(cases)('%s: %s', async (_name, timing, due, now, expected) => {
    mkdirSync(ticFolder(ticId), { recursive: true });
    writeFileSync(recordFile(), JSON.stringify([{ id: 'r_rhythm', kind: 'routine', title: 'Check', instruction: 'Check it', timing, enabled: true, createdAt: at(2026, 6, 1, 9, 0), nextAt: due, failures: 0, heldFor: due, heldLimit: true }]));
    setRoutineHooks({ tick: async () => undefined, missed: async () => undefined, limited: async () => false });
    vi.setSystemTime(now);
    const spy = vi.fn<RunRoutine>(async () => ({ outcome: 'ran' }));
    const stop = await startTicScheduler(spy);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await settleRoutineRuns();
    stop();
    if (expected === 'run') expect(spy).toHaveBeenCalledTimes(1);
    else {
      expect(spy).not.toHaveBeenCalled();
      expect((await readRoutineHistory(ticId)).map((row) => row.outcome)).toContain('skipped');
    }
  });
});
