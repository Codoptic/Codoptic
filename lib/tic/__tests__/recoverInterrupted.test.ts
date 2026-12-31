/**
 * Start-up recovery and channel lapses. A restart marks an approved action unknown only when nothing of Tic's is running, and
 * a request made from a chat channel that lapses gets one line back in that same chat.
 */
import { describe, expect, it } from 'vitest';
import { endTurn, busy, startTurn } from '../live';
import { registerChannelSender } from '../channelReplies';
import { INTERRUPTED, LAPSED_LINE, lapseAndTell, runTic } from '../loop';
import { recoverHands } from '../service';
import { visibleEntries } from '../conversations';
import { firstTic, readState, readThread, updateState } from '../store';
import { call, clock, MINUTE, scripted, standardTools, turn, useStateDir, type Run } from './adversary-harness';

useStateDir();

/** Makes one mail request to Sam, so an approval exists for the recovery to find. */
async function requestSend(id: string, runs: Run[], t: { now: () => number }, via?: { channel: 'whatsapp' | 'telegram' | 'slack' | 'email'; target: string }, to = 'sam@example.com') {
  const { model } = scripted([turn('', [call(`s-${to}`, 'mail_send', { to, body: 'Hi' })]), turn('Waiting for your yes.')]);
  await runTic(id, { text: `send ${to} a note`, via: 'mac' }, { tools: standardTools(runs), model, now: t.now, ...(via ? { replyTo: via } : {}) });
  return (await readState(id)).approvals.filter((item) => item.status === 'waiting').at(-1)!;
}

describe('a restart does not mark an action that is running now', () => {
  it('leaves an approved action alone while a turn is busy, and marks it once nothing runs', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const approval = await requestSend(tic.id, runs, t);
    await updateState(tic.id, (state) => { state.approvals.find((item) => item.id === approval.id)!.status = 'approved'; });

    const live = startTurn(tic.id, 'mac');
    expect(busy(tic.id)).toBe(true);
    await recoverHands();
    expect((await readState(tic.id)).approvals.find((item) => item.id === approval.id)!.status).toBe('approved');
    expect(visibleEntries(await readThread(tic.id)).some((entry) => entry.text === INTERRUPTED)).toBe(false);
    endTurn(tic.id, live, 'done');

    await recoverHands();
    expect((await readState(tic.id)).approvals.find((item) => item.id === approval.id)!.status).toBe('unknown');
    expect(visibleEntries(await readThread(tic.id)).filter((entry) => entry.text === INTERRUPTED)).toHaveLength(1);
    expect(runs).toEqual([]);

    // A second start in the same process does not mark it again, and never runs it.
    await recoverHands();
    expect(visibleEntries(await readThread(tic.id)).filter((entry) => entry.text === INTERRUPTED)).toHaveLength(1);
    expect(runs).toEqual([]);
  });
});

describe('a request made from a chat channel that lapses', () => {
  it('sends one line back to that same chat, however many requests lapsed in the batch', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const sent: { target: string; text: string }[] = [];
    registerChannelSender('whatsapp', tic.id, async (target, text) => { sent.push({ target, text }); });
    const via = { channel: 'whatsapp' as const, target: '+61400000001' };
    await requestSend(tic.id, runs, t, via, 'sam@example.com');
    await requestSend(tic.id, runs, t, via, 'ann@example.com');
    expect((await readState(tic.id)).approvals.filter((item) => item.replyTo).length).toBe(2);

    t.advance(31 * MINUTE);
    const lapsed = await lapseAndTell(tic.id, t.now(), {});
    expect(lapsed).toHaveLength(2);
    expect(sent).toEqual([{ target: '+61400000001', text: LAPSED_LINE }]);
    expect(runs).toEqual([]);

    // Nothing lapses twice, so nothing more is sent.
    await lapseAndTell(tic.id, t.now(), {});
    expect(sent).toHaveLength(1);
  });

  it('a request made in the chat does not send anything to a chat that is not running', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    await requestSend(tic.id, runs, t, { channel: 'telegram', target: '999' }, 'bo@example.com');
    t.advance(31 * MINUTE);
    const lapsed = await lapseAndTell(tic.id, t.now(), {});
    expect(lapsed.length).toBeGreaterThanOrEqual(1);
    expect(runs).toEqual([]);
  });
});
