import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { keepLastTry } from '../agents/lastTry';
import { canCorrect, canSaveAsExample, correctExpected } from '../agents/saveExample';
import { listTics, saveTic } from '../store';

// C14: "Save as example" only on a one-off run; a "Not met" row offers to correct the expected result, in the agent's example.
let folder = '';
beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'correct-tic-')); process.env.CODOPTIC_STATE_DIR = folder; });
afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(folder, { recursive: true, force: true }); });

describe('C14: which rows offer which button', () => {
  it('only a one-off run can be saved as an example; only a not-met row can be corrected', () => {
    expect(canSaveAsExample('ran')).toBe(true);
    expect(canSaveAsExample('not met')).toBe(false);
    expect(canSaveAsExample('met')).toBe(false);
    expect(canSaveAsExample('not run')).toBe(false);
    expect(canCorrect('not met')).toBe(true);
    expect(canCorrect('met')).toBe(false);
    expect(canCorrect('ran')).toBe(false);
  });
});

describe('C14: correcting the expected result of an example', () => {
  it('changes the expected result of the matching example, and refuses an empty or unknown one', async () => {
    const tic = await saveTic({ name: 'Corrector', colour: 'teal', about: 'Test.' });
    const { name: _name, ...spec } = blankAgent({ name: 'Corrector', purpose: 'Test.', instructions: 'Answer.', tools: [], examples: [{ input: 'Hello', expected: 'A greeting' }], starts: ['asked'] });
    await putAgent(tic.id, { ...spec, paused: true });
    await keepLastTry(tic.id, { at: 1, agent: 'Corrector', examples: [{ input: 'Hello', expected: 'A greeting', output: 'Hi there', outcome: 'not met', why: 'Different words.' }] });

    expect(await correctExpected(tic.id, 'Hello', '   ')).toMatchObject({ ok: false });
    expect(await correctExpected(tic.id, 'Unknown input', 'Hi')).toMatchObject({ ok: false });
    expect(await correctExpected(tic.id, 'Hello', 'Hi there, a friendly greeting')).toEqual({ ok: true, text: expect.any(String) });
    const after = (await listTics()).find((item) => item.id === tic.id)!;
    expect(after.agent?.examples).toEqual([{ input: 'Hello', expected: 'Hi there, a friendly greeting' }]);
  });
});
