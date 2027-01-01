/** Examples on an agent card: add, edit and delete, with the same limits as saving from a run. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addExample, deleteExample, editExample } from '../agents/exampleEdits';
import { blankAgent } from '../agents/agentFile';
import { putAgent } from '../agents/agentRoutine';
import { listTics, saveTic } from '../store';

describe('examples on an agent card', () => {
  let folder = '';
  beforeAll(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'examples-card-')); process.env.CODOPTIC_STATE_DIR = folder; });
  afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(folder, { recursive: true, force: true }); });

  async function agentTic(name: string, examples: Array<{ input: string; expected: string }> = []) {
    const tic = await saveTic({ name, colour: 'teal', about: 'Test.' });
    const { name: _name, ...spec } = blankAgent({ name, purpose: 'Test.', instructions: 'Answer.', tools: [], examples, starts: ['asked'] });
    await putAgent(tic.id, { ...spec, paused: true });
    return tic;
  }
  const examplesOf = async (id: string) => (await listTics()).find((item) => item.id === id)!.agent!.examples;

  it('adds an example, tidying its spaces, and refuses an empty one or a repeat', async () => {
    const tic = await agentTic('Adds');
    expect((await addExample(tic.id, '  Hello   there ', 'A greeting')).ok).toBe(true);
    expect(await examplesOf(tic.id)).toEqual([{ input: 'Hello there', expected: 'A greeting' }]);
    expect((await addExample(tic.id, 'Hello there', 'Again')).ok).toBe(false);
    expect((await addExample(tic.id, '   ', 'x')).ok).toBe(false);
    expect((await addExample(tic.id, 'x', '  ')).ok).toBe(false);
    expect(await examplesOf(tic.id)).toHaveLength(1);
  });

  it('edits one example by its place, and a change to a repeat input is refused', async () => {
    const tic = await agentTic('Edits', [{ input: 'a', expected: 'A' }, { input: 'b', expected: 'B' }]);
    expect((await editExample(tic.id, 1, 'b', 'Bee')).ok).toBe(true);
    expect(await examplesOf(tic.id)).toEqual([{ input: 'a', expected: 'A' }, { input: 'b', expected: 'Bee' }]);
    expect((await editExample(tic.id, 1, 'a', 'Dup')).ok).toBe(false);
    expect((await editExample(tic.id, 5, 'c', 'C')).ok).toBe(false);
  });

  it('deletes one example and keeps the others in order', async () => {
    const tic = await agentTic('Deletes', [{ input: 'a', expected: 'A' }, { input: 'b', expected: 'B' }, { input: 'c', expected: 'C' }]);
    expect((await deleteExample(tic.id, 1)).ok).toBe(true);
    expect(await examplesOf(tic.id)).toEqual([{ input: 'a', expected: 'A' }, { input: 'c', expected: 'C' }]);
    expect((await deleteExample(tic.id, 1)).ok).toBe(true);
    expect((await deleteExample(tic.id, 1)).ok).toBe(false);
  });

  it('a full set of ten is refused an eleventh, and a Tic without an agent is refused', async () => {
    const full = Array.from({ length: 10 }, (_, i) => ({ input: `in ${i}`, expected: `out ${i}` }));
    const tic = await agentTic('Full', full);
    const refused = await addExample(tic.id, 'eleventh', 'x');
    expect(refused).toMatchObject({ ok: false });
    expect((refused as { reason: string }).reason).toMatch(/up to 10 examples/);
    const plain = await saveTic({ name: 'No agent', colour: 'teal', about: 'Test.' });
    expect((await addExample(plain.id, 'a', 'b')).ok).toBe(false);
  });
});
