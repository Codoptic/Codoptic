/** Pause, the push switches and quiet hours, and the daily token limit. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { saveSettings } from '../settings';
import { ask, answer, inQuietHours, notify, runRoutine, say, ticTokensToday } from '../service';
import { firstTic, readState, readThread } from '../store';
import type { Routine } from '../types';
import { call, clock, makeTool, Run, scripted, turn, useStateDir } from './adversary-harness';

const pushed = vi.hoisted(() => [] as Array<{ title: string; body: string }>);
vi.mock('@/lib/remote/push', () => ({
  pushToPhones: vi.fn(async (note: { title: string; body: string }) => {
    pushed.push({ title: note.title, body: note.body });
    return 1;
  }),
}));

useStateDir();

const NOON = new Date(2026, 11, 28, 12, 0);
const TEN_PM = new Date(2026, 11, 28, 22, 0);

beforeEach(() => {
  pushed.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
});

afterEach(() => {
  vi.useRealTimers();
});

const brief = (): Routine => ({ id: 'r_brief', kind: 'brief', title: 'Morning brief', instruction: 'Brief me', timing: { kind: 'every', minutes: 60 }, enabled: true, createdAt: 0, nextAt: null, failures: 0 });

describe('paused', () => {
  it('say and answer refuse in plain words and record nothing', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { paused: true });
    await expect(say(id, 'hello', 'mac')).rejects.toThrow('Tic is paused. Unpause it to carry on.');
    expect(await answer(id, 'a_missing', true, false, 'phone')).toEqual({ ok: false, why: 'Tic is paused. Unpause it to carry on.' });
    expect(await readThread(id)).toEqual([]);
  });

  it('a channel gets one short “Tic is paused” reply, then nothing for an hour', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { paused: true });
    const first = await ask(id, 'hello', 'telegram');
    expect(first?.text).toContain('Tic is paused');
    expect(await ask(id, 'hello again', 'telegram')).toBeNull();
    vi.setSystemTime(new Date(NOON.getTime() + 61 * 60_000));
    expect((await ask(id, 'still there?', 'email'))?.text).toContain('Tic is paused');
    expect(await readThread(id)).toEqual([]);
  });

  it('a routine is recorded as skipped and does not run', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { paused: true });
    expect(await runRoutine(id, brief())).toEqual({ outcome: 'skipped', note: 'Paused by you.' });
    expect(await readThread(id)).toEqual([]);
  });

  it('works again once unpaused', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { paused: true });
    await saveSettings(id, { paused: false });
    await expect(say(id, 'hello', 'mac')).resolves.toEqual({ queued: false });
  });
});

describe('push switches and quiet hours', () => {
  it('quiet hours hold every push except a reminder', async () => {
    const { id } = await firstTic();
    vi.setSystemTime(TEN_PM);
    await notify(id, 'Brief', 'Body', 'brief');
    await notify(id, 'Check', 'Body', 'checkin');
    await notify(id, 'Waiting', 'Body', 'approval');
    expect(pushed).toEqual([]);
    await notify(id, 'Reminder', 'Call Sam', 'reminder');
    expect(pushed).toEqual([{ title: 'Reminder', body: 'Call Sam' }]);
  });

  it('outside quiet hours the pushes go', async () => {
    const { id } = await firstTic();
    await notify(id, 'Brief', 'Body', 'brief');
    expect(pushed).toHaveLength(1);
  });

  it('each switch stops its own kind, and an unnamed routine is always sent', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { notify: { briefs: false, checkins: true, reminders: true, approvals: false } });
    await notify(id, 'Brief', 'a', 'brief');
    await notify(id, 'Waiting', 'b', 'approval');
    await notify(id, 'Check', 'c', 'checkin');
    await notify(id, 'Routine', 'd', 'routine');
    expect(pushed.map((note) => note.title)).toEqual(['Check', 'Routine']);
  });

  it('a brief switched off is not pushed to the phone', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { notify: { briefs: false, checkins: true, reminders: true, approvals: true } });
    await notify(id, 'Morning brief', 'Body', 'brief');
    expect(pushed).toEqual([]);
  });

  it('quiet hours may run past midnight', () => {
    const span = { from: '21:00', to: '07:00' };
    expect(inQuietHours(span, new Date(2026, 11, 28, 22, 0))).toBe(true);
    expect(inQuietHours(span, new Date(2026, 11, 28, 6, 59))).toBe(true);
    expect(inQuietHours(span, new Date(2026, 11, 28, 7, 0))).toBe(false);
    expect(inQuietHours(span, NOON)).toBe(false);
    expect(inQuietHours(null, TEN_PM)).toBe(false);
  });
});

describe('daily token limit', () => {
  it('stops before a model call once today’s tokens reach the limit, and says when it resets', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { dailyTokens: 5000 });
    const t = clock();
    const model = scripted([turn('should not run')]);
    const reply = await runTic(id, { text: 'hello', via: 'phone' }, { tools: [], model: model.model, now: t.now, tokensToday: () => 5000 });
    expect(model.seen).toHaveLength(0);
    expect(reply?.text).toContain('5,000');
    expect(reply?.text).toContain('midnight');
  });

  it('runs as usual just below the limit', async () => {
    const { id } = await firstTic();
    await saveSettings(id, { dailyTokens: 5000 });
    const t = clock();
    const model = scripted([turn('Hello.')]);
    await runTic(id, { text: 'hello', via: 'phone' }, { tools: [], model: model.model, now: t.now, tokensToday: () => 4999 });
    expect(model.seen).toHaveLength(1);
  });

  it('an approval given before the limit is hit still runs; only the next model step waits', async () => {
    const { id } = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const tools = [makeTool('mail_send', 'send', runs, { preview: () => 'Send to Sam' })];
    const asking = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Thanks.' })]), turn('Waiting.')]);
    await runTic(id, { text: 'reply to Sam', via: 'phone' }, { tools, model: asking.model, now: t.now });
    const approval = (await readState(id)).approvals.find((item) => item.status === 'waiting')!;

    await saveSettings(id, { dailyTokens: 5000 });
    const after = scripted([turn('Sent.')]);
    const answered = await answerApproval(id, approval.id, true, { via: 'phone' }, { tools, model: after.model, now: t.now, tokensToday: () => 5000 });
    expect(runs).toHaveLength(1);
    expect(after.seen).toHaveLength(0);
    expect(answered.ok && answered.reply?.text).toContain('midnight');
  });

  it('reads today’s Tic tokens from the usage record without failing on an empty one', () => {
    expect(ticTokensToday()).toBe(0);
  });
});
