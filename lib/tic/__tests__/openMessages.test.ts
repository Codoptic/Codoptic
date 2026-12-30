/** Open messages: what is answered when a process ends in the middle of one, for every chat app, with writes in turn. */
import { describe, expect, it } from 'vitest';
import { closeOpen, openMessage, restartForTest, settleReplies, stopOpen, takeCutOff, trackReply, readOpen } from '../openMessages';
import { useStateDir } from './adversary-harness';

const TIC = 'tic_test';
useStateDir();

describe('open messages', () => {
  it('keeps two in flight, and after a restart reports both once, with where each one goes', async () => {
    await openMessage(TIC, { key: 'tg:1', channel: 'telegram', target: '42', at: 1 });
    await openMessage(TIC, { key: 'sl:2', channel: 'slack', target: 'D_OWNER', at: 2 });
    restartForTest();
    const cut = await takeCutOff(TIC, async () => false);
    expect(cut.map((item) => [item.key, item.channel, item.target]).sort()).toEqual([['sl:2', 'slack', 'D_OWNER'], ['tg:1', 'telegram', '42']]);
    // Said once: the list no longer holds them.
    expect(await takeCutOff(TIC, async () => false)).toEqual([]);
    expect(await readOpen(TIC)).toEqual([]);
  });

  it('keeps a message that is still in Tic’s queue, so it is answered and not reported as cut off', async () => {
    await openMessage(TIC, { key: 'wa:9', channel: 'whatsapp', target: 'own@jid', at: 9 });
    restartForTest();
    const cut = await takeCutOff(TIC, async (key) => key === 'wa:9');
    expect(cut).toEqual([]);
    expect((await readOpen(TIC)).map((item) => item.key)).toEqual(['wa:9']);
    await closeOpen(TIC, 'wa:9');
    expect(await readOpen(TIC)).toEqual([]);
  });

  it('gives the same result when a close and an open land at the same moment, 200 times', async () => {
    for (let index = 0; index < 200; index += 1) {
      await Promise.all([
        openMessage(TIC, { key: `race:${index}`, channel: 'telegram', target: '42', at: index }),
        index > 0 ? closeOpen(TIC, `race:${index - 1}`) : Promise.resolve(),
      ]);
    }
    expect((await readOpen(TIC)).map((item) => item.key)).toEqual(['race:199']);
    await closeOpen(TIC, 'race:199');
  });

  it('a stop waits for the replies in flight, so no write lands after it', async () => {
    let finished = false;
    trackReply(TIC, new Promise<void>((resolve) => setTimeout(() => { finished = true; resolve(); }, 20)));
    await stopOpen(TIC);
    expect(finished).toBe(true);
    await settleReplies(TIC);
  });

  it('a failed write is caught and never rejects into the caller', async () => {
    await expect(closeOpen('not a tic id!', 'x')).resolves.toBeUndefined();
  });
});
