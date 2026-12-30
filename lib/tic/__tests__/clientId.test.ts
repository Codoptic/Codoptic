/** A message sent from a screen carries its client id, so the screen can tell when the server holds it. */
import { describe, expect, it } from 'vitest';
import { runTic } from '../loop';
import { firstTic, readThread } from '../store';
import { clock, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

describe('a sent message keeps its client id', () => {
  it('writes the id onto the saved message', async () => {
    const tic = await firstTic();
    const t = clock();
    const { model } = scripted([turn('Hello.')]);
    await runTic(tic.id, { text: 'hi', via: 'phone', clientId: 'pending-1-abc' }, { tools: standardTools([]), model, now: t.now });
    const saved = (await readThread(tic.id)).find((entry) => entry.role === 'you');
    expect(saved).toMatchObject({ text: 'hi', clientId: 'pending-1-abc' });
  });
});
