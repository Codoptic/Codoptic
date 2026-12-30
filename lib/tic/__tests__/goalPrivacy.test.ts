// @vitest-environment node
/**
 * A goal started from a chat is checked on the local model when the conversation holds private words, decided from the
 * conversation itself. The cloud model is never asked about them.
 */
import { describe, expect, it, vi } from 'vitest';

const { cloud } = vi.hoisted(() => ({ cloud: vi.fn(() => { throw new Error('the cloud model was asked'); }) }));
vi.mock('../model', async (importOriginal) => {
  const real = await importOriginal<typeof import('../model')>();
  return { ...real, cloudSession: cloud, localSession: vi.fn(async () => null) };
});

import { startFresh, startGoal } from '../service';
import { firstTic, appendEntry } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

describe('a goal started from a chat in a private conversation', () => {
  it('is refused without a local model, and the cloud model is never asked', async () => {
    const tic = await firstTic();
    await startFresh(tic.id, true);
    await appendEntry(tic.id, { role: 'you', text: 'My tax file number is private.', via: 'mac', private: true });
    const reply = await startGoal(tic.id, 'the leases are booked.');
    expect(reply).toMatchObject({ refused: expect.stringContaining('No local model is ready') });
    expect(cloud).not.toHaveBeenCalled();
  });
});
