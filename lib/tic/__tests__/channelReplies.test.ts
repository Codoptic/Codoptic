/** A chat channel waits for the reply to a message it queued while Tic was busy; a stop or a restart must not leave it hanging. */
import { describe, expect, it } from 'vitest';
import { settleReply, waitForReply } from '../channelReplies';

describe('channel reply waiters', () => {
  it('hands the reply to the channel that waits for it', async () => {
    const reply = waitForReply('w_one');
    settleReply('w_one', { id: 'e1', at: 1, role: 'tic', text: 'Here.' });
    await expect(reply).resolves.toMatchObject({ text: 'Here.' });
  });

  it('settles with nothing when told to, and a second settle does nothing', async () => {
    const reply = waitForReply('w_two');
    settleReply('w_two', null);
    settleReply('w_two', { id: 'e2', at: 2, role: 'tic', text: 'late' });
    await expect(reply).resolves.toBeNull();
  });

  it('ignores a settle for a waiter that was never made', () => {
    expect(() => settleReply('w_missing', null)).not.toThrow();
  });
});
