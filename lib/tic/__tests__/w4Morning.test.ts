/** Quiet hours: what they held goes out once when they end, as one message, and only what is still true when it goes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notify } from '../service';
import { firstTic, updateState } from '../store';
import { heldCount, holdForMorning, sendMorning } from '../morning';
import { noteChannelState, outageOpen, setOutageAlert } from '../channels/outage';
import { useStateDir } from './adversary-harness';

const pushed = vi.hoisted(() => [] as Array<{ title: string; body: string; tag: string; kind?: string }>);
vi.mock('@/lib/remote/push', () => ({
  pushToPhones: vi.fn(async (note: { title: string; body: string; tag: string }, kind?: string) => {
    pushed.push({ title: note.title, body: note.body, tag: note.tag, kind });
    return 1;
  }),
}));

useStateDir();

const TEN_PM = new Date(2026, 11, 28, 22, 0);
const SEVEN_AM = new Date(2026, 11, 29, 7, 0);
const SEVEN_TEN = new Date(2026, 11, 29, 7, 10);

beforeEach(() => {
  pushed.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TEN_PM);
});

afterEach(() => {
  vi.useRealTimers();
});

async function addApproval(id: string, approvalId: string, status: 'waiting' | 'approved' | 'lapsed', expiresAt: number, preview = 'Send to Sam: Thanks') {
  await updateState(id, (state) => {
    state.approvals.push({ id: approvalId, tool: 'mail_send', kind: 'send', input: {}, digest: 'd', preview, why: '', canRemember: false, createdAt: TEN_PM.getTime(), expiresAt, status });
  });
}

describe('an approval held by quiet hours', () => {
  it('is sent once when quiet hours end, with its own tag, and not again', async () => {
    const { id } = await firstTic();
    await addApproval(id, 'ap_1', 'waiting', SEVEN_AM.getTime() + 30 * 60_000);
    await notify(id, 'Waiting for your yes', 'Send to Sam: Thanks', 'approval', { approvalId: 'ap_1' });
    expect(pushed).toEqual([]);
    expect(await heldCount(id)).toBe(1);

    expect(await sendMorning(id, TEN_PM.getTime(), true)).toBe(0);
    vi.setSystemTime(SEVEN_AM);
    expect(await sendMorning(id, SEVEN_AM.getTime(), false)).toBe(1);
    expect(pushed).toEqual([{ title: 'Waiting for your yes', body: 'Send to Sam: Thanks', tag: 'tic-approval-ap_1', kind: 'needs' }]);
    expect(await sendMorning(id, SEVEN_TEN.getTime(), false)).toBe(0);
    expect(await heldCount(id)).toBe(0);
  });

  it('that has lapsed by the morning is told as lapsed, never as waiting', async () => {
    const { id } = await firstTic();
    await addApproval(id, 'ap_2', 'waiting', TEN_PM.getTime() + 30 * 60_000);
    await notify(id, 'Waiting for your yes', 'Send to Sam: Thanks', 'approval', { approvalId: 'ap_2' });
    vi.setSystemTime(SEVEN_AM);
    await sendMorning(id, SEVEN_AM.getTime(), false);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.title).toBe('No yes came in time');
    expect(pushed[0]!.body).toBe('Nothing was done for: Send to Sam: Thanks');
    expect(JSON.stringify(pushed)).not.toContain('Waiting for your yes');
  });

  it('that was answered while quiet hours ran is not sent at all', async () => {
    const { id } = await firstTic();
    await addApproval(id, 'ap_3', 'approved', SEVEN_AM.getTime() + 30 * 60_000);
    await notify(id, 'Waiting for your yes', 'Send to Sam: Thanks', 'approval', { approvalId: 'ap_3' });
    vi.setSystemTime(SEVEN_AM);
    expect(await sendMorning(id, SEVEN_AM.getTime(), false)).toBe(0);
    expect(pushed).toEqual([]);
  });

  it('several held things become one short message, not one push each', async () => {
    const { id } = await firstTic();
    await addApproval(id, 'ap_4', 'waiting', SEVEN_AM.getTime() + 30 * 60_000, 'Pay Sam $20');
    await addApproval(id, 'ap_5', 'waiting', SEVEN_AM.getTime() + 30 * 60_000, 'Book the room');
    await notify(id, 'Waiting for your yes', 'Pay Sam $20', 'approval', { approvalId: 'ap_4' });
    await notify(id, 'Waiting for your yes', 'Book the room', 'approval', { approvalId: 'ap_5' });
    await holdForMorning(id, { title: 'Morning brief did not run', body: 'It was due 07:30 and the Mac was asleep.' });
    vi.setSystemTime(SEVEN_AM);
    expect(await sendMorning(id, SEVEN_AM.getTime(), false)).toBe(1);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]!.title).toBe('3 things from overnight');
    expect(pushed[0]!.body).toContain('• Waiting for your yes: Pay Sam $20');
    expect(pushed[0]!.body).toContain('• Morning brief did not run: It was due 07:30');
    expect(pushed[0]!.kind).toBe('needs');
  });

  it('each approval in the open has its own tag, so a later one never replaces an earlier one', async () => {
    const { id } = await firstTic();
    vi.setSystemTime(SEVEN_AM);
    await addApproval(id, 'ap_6', 'waiting', SEVEN_AM.getTime() + 30 * 60_000);
    await addApproval(id, 'ap_7', 'waiting', SEVEN_AM.getTime() + 30 * 60_000);
    await notify(id, 'Waiting for your yes', 'One', 'approval', { approvalId: 'ap_6' });
    await notify(id, 'Waiting for your yes', 'Two', 'approval', { approvalId: 'ap_7' });
    expect(pushed.map((note) => note.tag)).toEqual(['tic-approval-ap_6', 'tic-approval-ap_7']);
  });
});

describe('a channel that stops', () => {
  const LATER = new Date(2026, 11, 29, 12, 0).getTime();

  it('is told once through the phone, and not again while it stays broken', async () => {
    const { id } = await firstTic();
    const told: string[] = [];
    setOutageAlert(async (alert) => { told.push(`${alert.channel}: ${alert.title}`); });
    await noteChannelState(id, 'telegram', 'bad_token', 'Telegram rejected the token.', LATER);
    await noteChannelState(id, 'telegram', 'bad_token', 'Telegram rejected the token.', LATER + 1000);
    await noteChannelState(id, 'telegram', 'offline', 'Telegram could not be reached.', LATER + 2000);
    expect(told).toEqual(['telegram: Telegram has stopped']);
    expect(await outageOpen(id, 'telegram')).toBe(true);
  });

  it('that goes up and down is not told again within ten minutes of coming back, for the same reason', async () => {
    const { id } = await firstTic();
    const told: string[] = [];
    setOutageAlert(async (alert) => { told.push(alert.title); });
    await noteChannelState(id, 'telegram', 'bad_token', 'Telegram rejected the token.', LATER);
    await noteChannelState(id, 'telegram', 'running', undefined, LATER + 60_000);
    await noteChannelState(id, 'telegram', 'bad_token', 'Telegram rejected the token.', LATER + 3 * 60_000);
    expect(told).toHaveLength(1);
    expect(await outageOpen(id, 'telegram')).toBe(true);
  });

  it('is told again after it had worked for ten minutes, or for a different reason', async () => {
    const { id } = await firstTic();
    const told: string[] = [];
    setOutageAlert(async (alert) => { told.push(alert.body); });
    await noteChannelState(id, 'telegram', 'bad_token', 'Telegram rejected the token.', LATER);
    await noteChannelState(id, 'telegram', 'running', undefined, LATER + 60_000);
    await noteChannelState(id, 'telegram', 'bad_token', 'Telegram rejected the token.', LATER + 20 * 60_000);
    await noteChannelState(id, 'telegram', 'running', undefined, LATER + 21 * 60_000);
    await noteChannelState(id, 'telegram', 'conflict', 'Telegram sees another copy of Tic.', LATER + 22 * 60_000);
    expect(told).toHaveLength(3);
    expect(told[2]).toContain('another copy of Tic');
  });

  it('keeps what was told in the Tic’s folder, so a restart does not tell it again', async () => {
    const { id } = await firstTic();
    const told: string[] = [];
    setOutageAlert(async (alert) => { told.push(alert.title); });
    await noteChannelState(id, 'slack', 'bad_token', 'Slack did not accept the token.', LATER);
    // A new process reads the same file: the break is still open, so it is not told again.
    await noteChannelState(id, 'slack', 'bad_token', 'Slack did not accept the token.', LATER + 1000);
    expect(told).toEqual(['Slack has stopped']);
  });

  it('held overnight, is not sent in the morning once the channel has worked again', async () => {
    const { id } = await firstTic();
    setOutageAlert(async () => undefined);
    await noteChannelState(id, 'slack', 'bad_token', 'Slack did not accept the token.', LATER);
    await holdForMorning(id, { title: 'Slack has stopped', body: 'Slack did not accept the token.', channel: 'slack' });
    await noteChannelState(id, 'slack', 'running', undefined, LATER + 1000);
    vi.setSystemTime(SEVEN_AM);
    expect(await sendMorning(id, SEVEN_AM.getTime(), false)).toBe(0);
    expect(pushed).toEqual([]);
  });
});

describe('phone switches and tags on Tic’s own pushes', () => {
  it('a routine result is a “done” push, an approval a “needs” push', async () => {
    const { id } = await firstTic();
    vi.setSystemTime(new Date(2026, 11, 28, 12, 0));
    await notify(id, 'Brief', 'Body', 'brief');
    await addApproval(id, 'ap_8', 'waiting', new Date(2026, 11, 28, 12, 30).getTime());
    await notify(id, 'Waiting for your yes', 'Body', 'approval', { approvalId: 'ap_8' });
    expect(pushed.map((note) => note.kind)).toEqual(['done', 'needs']);
  });
});
