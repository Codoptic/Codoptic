/**
 * An approval's card and its one note are already in the chat where the request was made. So the phone hears of it as before, a chat
 * channel hears of it only when the request came from a background turn, and nothing else is written in the chat for it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval } from '../types';
import { approvalWaiting, morningTick } from '../service';
import { saveSettings } from '../settings';
import { firstTic, readThread, updateState } from '../store';
import { GENERIC_APPROVAL } from '../morning';
import { useStateDir } from './adversary-harness';

const pushed = vi.hoisted(() => [] as Array<{ title: string; body: string; kind?: string }>);
vi.mock('@/lib/remote/push', () => ({
  phoneState: vi.fn(async () => 'on'),
  pushToPhones: vi.fn(async (note: { title: string; body: string }, kind?: string) => {
    pushed.push({ title: note.title, body: note.body, kind });
    return 1;
  }),
}));

const telegram = vi.hoisted(() => [] as string[]);
vi.mock('../channels/telegram', () => ({
  sendToOwner: vi.fn(async (_ticId: string, text: string) => {
    telegram.push(text);
    return true;
  }),
}));

useStateDir();

const at = (h: number, m = 0) => new Date(2026, 5, 9, h, m).getTime();
const PREVIEW = 'Send an email to Sam: Thanks for the plans';
let ticId: string;

beforeEach(async () => {
  pushed.length = 0;
  telegram.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at(12));
  ticId = (await firstTic()).id;
  await saveSettings(ticId, { quiet: null, telegram: { on: true, chatId: 1 } } as never);
});

const approval = (id: string, status: Approval['status'] = 'waiting', expiresAt = at(12) + 60 * 60_000): Approval =>
  ({ id, tool: 'mail_send', kind: 'send', input: {}, digest: 'd', preview: PREVIEW, why: '', canRemember: false, createdAt: at(12), expiresAt, status }) as Approval;

const texts = async () => (await readThread(ticId)).map((entry) => entry.text);

describe('an approval asked for in the chat', () => {
  it('from the app: the phone hears of it, and no chat channel or chat note is added beside the card', async () => {
    await approvalWaiting(ticId, approval('a_app'), 'phone');
    expect(pushed).toEqual([expect.objectContaining({ title: 'Waiting for your yes', kind: 'needs' })]);
    expect(telegram).toHaveLength(0);
    expect((await texts()).filter((text) => text.includes('Waiting for your yes'))).toHaveLength(0);
  });

  it('from Telegram: one phone push, and nothing sent back to Telegram beside its card', async () => {
    await approvalWaiting(ticId, approval('a_tg'), 'telegram');
    expect(pushed).toHaveLength(1);
    expect(telegram).toHaveLength(0);
    expect((await texts()).filter((text) => text.includes('Waiting for your yes'))).toHaveLength(0);
  });
});

describe('an approval asked for by a background turn', () => {
  it('in the day, from a routine: the phone hears of it, and Telegram gets one generic line, never the preview', async () => {
    await approvalWaiting(ticId, approval('a_routine'), 'routine');
    expect(pushed).toHaveLength(1);
    expect(telegram).toEqual([GENERIC_APPROVAL]);
    expect(telegram.join(' ')).not.toContain('Sam');
    expect((await texts()).filter((text) => text.includes('Waiting for your yes'))).toHaveLength(0);
  });

  it('in the day, from a goal: the same as a routine', async () => {
    await approvalWaiting(ticId, approval('a_goal'), 'goal');
    expect(pushed).toHaveLength(1);
    expect(telegram).toEqual([GENERIC_APPROVAL]);
  });

  it('at night, from a routine: held, then in the morning the phone hears it once and Telegram gets one generic line', async () => {
    await saveSettings(ticId, { quiet: { from: '22:00', to: '07:00' } } as never);
    vi.setSystemTime(at(23));
    await updateState(ticId, (state) => void state.approvals.push(approval('a_night', 'waiting', at(23) + 9 * 60 * 60_000)));
    await approvalWaiting(ticId, approval('a_night', 'waiting', at(23) + 9 * 60 * 60_000), 'routine');
    expect(pushed).toHaveLength(0);
    expect(telegram).toHaveLength(0);
    vi.setSystemTime(at(7, 10));
    await morningTick(ticId, at(7, 10));
    expect(pushed).toHaveLength(1);
    expect(telegram).toEqual([GENERIC_APPROVAL]);
    expect((await texts()).filter((text) => text.includes('Waiting for your yes'))).toHaveLength(0);
  });

  it('at night, from the app: held, and in the morning the phone hears it but Telegram does not', async () => {
    await saveSettings(ticId, { quiet: { from: '22:00', to: '07:00' } } as never);
    vi.setSystemTime(at(23));
    await updateState(ticId, (state) => void state.approvals.push(approval('a_night_app', 'waiting', at(23) + 9 * 60 * 60_000)));
    await approvalWaiting(ticId, approval('a_night_app', 'waiting', at(23) + 9 * 60 * 60_000), 'phone');
    vi.setSystemTime(at(7, 10));
    await morningTick(ticId, at(7, 10));
    expect(pushed).toHaveLength(1);
    expect(telegram).toHaveLength(0);
  });
});

describe('an approval that lapses', () => {
  it('asked for in the app is told by the phone only, with no chat note', async () => {
    await updateState(ticId, (state) => {
      state.approvals.push(approval('a_lapsed', 'lapsed', at(12) - 1));
    });
    await saveSettings(ticId, { quiet: { from: '22:00', to: '07:00' } } as never);
    vi.setSystemTime(at(23));
    await approvalWaiting(ticId, approval('a_lapsed', 'waiting', at(12) - 1), 'phone');
    vi.setSystemTime(at(7, 10));
    await morningTick(ticId, at(7, 10));
    expect(telegram).toHaveLength(0);
    expect((await texts()).filter((text) => text.includes('did not answer') || text.includes('No yes'))).toHaveLength(0);
  });
});
