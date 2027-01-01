/**
 * An agent's card carries its own latest comparison, read from its own Tic's jobs. The Tic open on the screen may be another
 * one, so an agent in a Tic that is not open still shows its progress and result (V1_E4 point 1).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allAgentCards } from '../agents/agentView';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { startJob, waitForJobEnd } from '../jobs';
import { saveTic } from '../store';

describe('each agent card shows its own comparison, whichever Tic is open', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-comparison-card-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('a comparison running in another Tic shows its progress on that agent, and the open Tic has none', async () => {
    const open = await saveTic({ name: 'Open Tic', colour: 'blue', about: '' });
    const other = await saveTic({ name: 'Other Tic', colour: 'teal', about: '' });
    const { name: _n, ...rest } = blankAgent({ name: 'Other Tic', purpose: 'Writes a note.', instructions: 'Write a note.', tools: [], starts: [], examples: [{ input: 'a', expected: 'b' }] });
    await putAgent(other.id, { ...rest, paused: false });
    let finish: ((value: { state: 'done'; summary: string }) => void) | undefined;
    const job = await startJob(other.id, {
      name: 'Compare Other Tic',
      kind: 'compare',
      safe: true,
      request: '{}',
      run: async (run) => {
        await run.progress('2 of 10 runs done.');
        return new Promise((resolve) => { finish = resolve; });
      },
    });
    // Let the run reach its first progress line before reading the cards.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const cards = await allAgentCards([]);
    const mine = cards.find((card) => card.ticId === other.id);
    expect(mine?.comparison).toMatchObject({ id: job.id, state: 'running', progress: '2 of 10 runs done.', canContinue: false });
    expect(mine?.examples).toBe(1);
    expect(cards.find((card) => card.ticId === open.id)?.comparison ?? null).toBeNull();

    finish?.({ state: 'done', summary: 'Other Tic: the change helped.' });
    await waitForJobEnd(job.id);
    const after = (await allAgentCards([])).find((card) => card.ticId === other.id);
    expect(after?.comparison).toMatchObject({ state: 'done', summary: 'Other Tic: the change helped.' });
  });
});
