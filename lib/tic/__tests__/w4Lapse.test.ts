/**
 * A request that lapses by day: the chat already has its lapsed note, so nothing is added there; the phone hears once per batch;
 * a chat channel hears only for a background request, once, and never on a channel that was already told the line.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval } from '../types';
import { lapseRequests } from '../service';
import { LAPSED_LINE } from '../loop';
import { saveSettings } from '../settings';
import { firstTic, readThread, updateState } from '../store';
import { registerChannelSender } from '../channelReplies';
import { GENERIC_LAPSED } from '../morning';
import { useStateDir } from './adversary-harness';

const phone = vi.hoisted(() => ({ state: 'on' as 'none' | 'off' | 'on' }));
const pushed = vi.hoisted(() => [] as Array<{ title: string; body: string }>);
vi.mock('@/lib/remote/push', () => ({
  phoneState: vi.fn(async () => phone.state),
  pushToPhones: vi.fn(async (note: { title: string; body: string }) => {
    if (phone.state !== 'on') return 0;
    pushed.push({ title: note.title, body: note.body });
    return 1;
  }),
}));

const telegramOwner = vi.hoisted(() => [] as string[]);
vi.mock('../channels/telegram', () => ({
  sendToOwner: vi.fn(async (_ticId: string, text: string) => {
    telegramOwner.push(text);
    return true;
  }),
}));

useStateDir();

const NOON = new Date(2026, 5, 9, 12, 0).getTime();
let ticId: string;
let telegramReplies: string[];

beforeEach(async () => {
  pushed.length = 0;
  telegramOwner.length = 0;
  telegramReplies = [];
  phone.state = 'on';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
  ticId = (await firstTic()).id;
  await saveSettings(ticId, { quiet: null, telegram: { on: true, chatId: 1 } } as never);
  registerChannelSender('telegram', ticId, async (_target, text) => void telegramReplies.push(text));
});

/** A request that waited and ran out of time at 11:00 (so it lapses now). */
async function lapsing(options: { replyTo?: boolean; background?: boolean }): Promise<void> {
  const item = {
    id: 'a_lapse', tool: 'mail_send', kind: 'send', input: {}, digest: 'd', preview: 'Send an email to Sam: Thanks', why: '', canRemember: false,
    createdAt: NOON - 3_600_000, expiresAt: NOON - 3_600_000, status: 'waiting',
    ...(options.replyTo ? { replyTo: { channel: 'telegram', target: '1' } } : {}),
    ...(options.background ? { background: true } : {}),
  } as Approval;
  await updateState(ticId, (state) => void state.approvals.push(item));
}

const lapseNoteCount = async () => (await readThread(ticId)).filter((entry) => entry.text.startsWith('No yes came in time')).length;

describe('a request from the app that lapses by day', () => {
  it('with the phone on: one phone line, and no chat note or Telegram line', async () => {
    await lapsing({});
    await lapseRequests(ticId, NOON);
    expect(pushed).toEqual([expect.objectContaining({ title: 'No yes came in time' })]);
    expect(telegramOwner).toHaveLength(0);
    expect(await lapseNoteCount()).toBe(0);
  });

  it('with no phone paired: no Telegram line and no chat note', async () => {
    phone.state = 'none';
    await lapsing({});
    await lapseRequests(ticId, NOON);
    expect(telegramOwner).toHaveLength(0);
    expect(await lapseNoteCount()).toBe(0);
  });
});

describe('a request from Telegram that lapses by day', () => {
  it('with the phone on: exactly one Telegram line, the one lapseAndTell sends', async () => {
    await lapsing({ replyTo: true });
    await lapseRequests(ticId, NOON);
    expect(telegramReplies).toEqual([LAPSED_LINE]);
    expect(telegramOwner).toHaveLength(0);
    expect(pushed).toHaveLength(1);
    expect(await lapseNoteCount()).toBe(0);
  });

  it('with no phone paired: still exactly one Telegram line', async () => {
    phone.state = 'none';
    await lapsing({ replyTo: true });
    await lapseRequests(ticId, NOON);
    expect(telegramReplies).toEqual([LAPSED_LINE]);
    expect(telegramOwner).toHaveLength(0);
  });
});

describe('a routine request that lapses by day', () => {
  it('with the phone on: the phone hears once, and Telegram gets one generic line', async () => {
    await lapsing({ background: true });
    await lapseRequests(ticId, NOON);
    expect(pushed).toHaveLength(1);
    expect(telegramOwner).toEqual([GENERIC_LAPSED]);
    expect(await lapseNoteCount()).toBe(0);
  });

  it('with no phone paired: Telegram gets the one generic line', async () => {
    phone.state = 'none';
    await lapsing({ background: true });
    await lapseRequests(ticId, NOON);
    expect(pushed).toHaveLength(0);
    expect(telegramOwner).toEqual([GENERIC_LAPSED]);
  });
});
