// @vitest-environment node
/**
 * A goal started from a chat is checked on the local model when the conversation holds private words, decided from the
 * conversation itself. The cloud model is never asked about them.
 */
import { describe, expect, it, vi } from 'vitest';

const { cloud, start } = vi.hoisted(() => ({ cloud: vi.fn(() => { throw new Error('the cloud model was asked'); }), start: vi.fn(async () => false) }));
vi.mock('../model', async (importOriginal) => {
  const real = await importOriginal<typeof import('../model')>();
  return { ...real, cloudSession: cloud, localSession: vi.fn(async () => null) };
});
// The model on this Mac is not installed here: the chat's own starter is asked, and says no.
vi.mock('../localServer', async (importOriginal) => {
  const real = await importOriginal<typeof import('../localServer')>();
  return { ...real, ensureLocalModel: start };
});

import { startFresh, startGoal } from '../service';
import { firstTic, appendEntry } from '../store';
import { listJobs, stopJob, waitForJobEnd } from '../jobs';
import { useStateDir } from './adversary-harness';

useStateDir();

describe('a goal started from a chat in a private conversation', () => {
  it('waits for the model on this Mac with a plain question, and the cloud model is never asked', async () => {
    const tic = await firstTic();
    await startFresh(tic.id, true);
    await appendEntry(tic.id, { role: 'you', text: 'My tax file number is private.', via: 'mac', private: true });
    const reply = await startGoal(tic.id, 'the leases are booked.');
    expect(reply).toHaveProperty('started');
    let job = (await listJobs(tic.id)).at(-1)!;
    for (let i = 0; i < 50 && job.state !== 'waiting'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      job = (await listJobs(tic.id)).at(-1)!;
    }
    expect(job.state).toBe('waiting');
    expect(job.progress).toContain('This now needs the model on this Mac. Start it, and I will carry on.');
    expect(start).toHaveBeenCalled();
    expect(cloud).not.toHaveBeenCalled();
    await stopJob(tic.id, job.id);
    await waitForJobEnd(job.id);
  });
});
