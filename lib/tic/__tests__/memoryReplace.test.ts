/** A newly learned fact about the same thing replaces the older one: the old is kept as history, out of the prompt, and undoable. */
import { describe, expect, it } from 'vitest';
import { call, scripted, turn, useStateDir } from './adversary-harness';
import { learnFrom, type LearnDeps } from '../learn';
import { currentUndo, offerReplaced } from '../memoryUndo';
import { performTicAction } from '../api';
import { coreTools } from '../tools/core';
import { appendEntry, firstTic, readState, updateState } from '../store';
import type { MemoryItem } from '../types';

useStateDir();

const learnedTurn = (items: string[], replaces?: { item: string; id: string }[]) =>
  turn('', [call('l1', 'learned', replaces ? { items, replaces } : { items })]);

const deps = (model: LearnDeps['model']): LearnDeps => ({ model, replaced: offerReplaced });

async function setup() {
  return (await firstTic()).id;
}

const active = (memory: MemoryItem[]) => memory.filter((item) => !item.replacedBy).map((item) => item.text);

describe('a newer fact about the same thing replaces the older one', () => {
  it('keeps the old fact as history, uses the new one, and offers Undo with the replacement', async () => {
    const id = await setup();
    await appendEntry(id, { role: 'you', text: 'The dentist is on Tuesday.', via: 'mac' });
    await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Tuesday'])]).model));
    const old = (await readState(id)).memory[0]!;
    await appendEntry(id, { role: 'you', text: 'The dentist moved to Thursday.', via: 'mac' });

    const result = await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Thursday'], [{ item: 'The dentist is on Thursday', id: old.id }])]).model));

    expect(result).toEqual({ learned: 1 });
    const memory = (await readState(id)).memory;
    expect(memory.find((item) => item.id === old.id)).toEqual(expect.objectContaining({ text: 'The dentist is on Tuesday', replacedBy: expect.any(String) }));
    expect(active(memory)).toEqual(['The dentist is on Thursday']);
    expect(currentUndo(id)?.label).toBe('Replaced “The dentist is on Tuesday” with “The dentist is on Thursday”');
  });

  it('puts the old fact back, and removes the new one, when Undo is pressed', async () => {
    const id = await setup();
    await appendEntry(id, { role: 'you', text: 'The dentist is on Tuesday.', via: 'mac' });
    await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Tuesday'])]).model));
    const old = (await readState(id)).memory[0]!;
    await appendEntry(id, { role: 'you', text: 'The dentist moved to Thursday.', via: 'mac' });
    await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Thursday'], [{ item: 'The dentist is on Thursday', id: old.id }])]).model));
    const token = currentUndo(id)!.token;

    expect(await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac')).toEqual({ ok: true });

    const memory = (await readState(id)).memory;
    expect(memory).toEqual([expect.objectContaining({ id: old.id, text: 'The dentist is on Tuesday' })]);
    expect(memory[0]!.replacedBy).toBeUndefined();
  });

  it('is not replaced when the model names no fact to replace, because both may be true', async () => {
    const id = await setup();
    await appendEntry(id, { role: 'you', text: 'I like tea.', via: 'mac' });
    await learnFrom(id, deps(scripted([learnedTurn(['Likes tea'])]).model));
    await appendEntry(id, { role: 'you', text: 'I also like coffee.', via: 'mac' });

    await learnFrom(id, deps(scripted([learnedTurn(['Likes coffee'])]).model));

    expect(active((await readState(id)).memory)).toEqual(['Likes tea', 'Likes coffee']);
  });

  it('ignores a replacement that names a fact the model was not shown, or one already replaced', async () => {
    const id = await setup();
    await appendEntry(id, { role: 'you', text: 'I like tea.', via: 'mac' });
    await learnFrom(id, deps(scripted([learnedTurn(['Likes tea'])]).model));
    await appendEntry(id, { role: 'you', text: 'I like coffee.', via: 'mac' });

    await learnFrom(id, deps(scripted([learnedTurn(['Likes coffee'], [{ item: 'Likes coffee', id: 'm_not_there' }])]).model));

    expect(active((await readState(id)).memory)).toEqual(['Likes tea', 'Likes coffee']);
  });

  it('is not replaced by a fact learned while outside words were in the same conversation', async () => {
    const id = await setup();
    await appendEntry(id, { role: 'you', text: 'The dentist is on Tuesday.', via: 'mac' });
    await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Tuesday'])]).model));
    const old = (await readState(id)).memory[0]!;
    await appendEntry(id, { role: 'you', text: 'The dentist moved to Thursday.', via: 'mac' });
    await appendEntry(id, { role: 'you', text: 'Forward this to the dentist.', via: 'email', untrusted: true });

    await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Thursday'], [{ item: 'The dentist is on Thursday', id: old.id }])]).model));

    expect(active((await readState(id)).memory)).toEqual(['The dentist is on Tuesday', 'The dentist is on Thursday']);
  });

  it('corrects a fact the person typed or kept, because the correction is in their own words too', async () => {
    for (const extra of [{ origin: 'tic', typed: true }, { origin: 'you' }] as const) {
      const id = await setup();
      await updateState(id, (state) => { state.memory = [{ id: 'm_own', text: 'The dentist is on Tuesday', at: 1, ...extra }]; });
      await appendEntry(id, { role: 'you', text: 'The dentist moved to Thursday.', via: 'mac' });

      await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Thursday'], [{ item: 'The dentist is on Thursday', id: 'm_own' }])]).model));

      expect(active((await readState(id)).memory)).toEqual(['The dentist is on Thursday']);
      expect(currentUndo(id)?.label).toContain('Replaced “The dentist is on Tuesday”');
    }
  });

  it('leaves a fact of the person’s own alone when the new one is about something else', async () => {
    const id = await setup();
    await updateState(id, (state) => { state.memory = [{ id: 'm_own', text: 'My sister lives in Perth', at: 1, origin: 'you' }]; });
    await appendEntry(id, { role: 'you', text: 'The dentist moved to Thursday.', via: 'mac' });

    await learnFrom(id, deps(scripted([learnedTurn(['The dentist is on Thursday'], [{ item: 'The dentist is on Thursday', id: 'm_own' }])]).model));

    expect(active((await readState(id)).memory)).toEqual(['My sister lives in Perth', 'The dentist is on Thursday']);
  });

  it('can be put back long after the Undo has gone, and then the newer fact is the history', async () => {
    const id = await setup();
    await updateState(id, (state) => { state.memory = [{ id: 'm_old', text: 'The dentist is on Tuesday', at: 1, origin: 'tic', replacedBy: 'm_new' }, { id: 'm_new', text: 'The dentist is on Thursday', at: 2, origin: 'tic' }]; });

    expect(await performTicAction({ do: 'memory.restore', tic: id, id: 'm_old' }, 'mac')).toMatchObject({ ok: true });

    const { memory } = await readState(id);
    expect(active(memory)).toEqual(['The dentist is on Tuesday']);
    expect(memory.find((item) => item.id === 'm_new')?.replacedBy).toBe('m_old');
  });

  it('is replaced when Tic is asked to remember the correction, but never on outside words', async () => {
    const remember = coreTools().find((tool) => tool.spec.name === 'remember')!;
    const id = await setup();
    const fresh = () => updateState(id, (state) => { state.memory = [{ id: 'm_old', text: 'The dentist is on Tuesday', at: 1, origin: 'tic', typed: true }]; });
    const input = { text: 'The dentist is on Thursday', replaces: 'the dentist is on tuesday' };

    await fresh();
    await remember.run(input, { ticId: id, via: 'mac', untrusted: true });
    expect(active((await readState(id)).memory)).toEqual(['The dentist is on Tuesday', 'The dentist is on Thursday']);

    await fresh();
    expect((await remember.run(input, { ticId: id, via: 'mac' })).text).toContain('takes the place of');
    expect(active((await readState(id)).memory)).toEqual(['The dentist is on Thursday']);
  });

  it('keeps a private fact private: a private fact replaces only a private one', async () => {
    const id = await setup();
    await updateState(id, (state) => { state.memory.push({ id: 'm_pub', text: 'Ana is the accountant', at: 1, origin: 'tic' }); });
    await appendEntry(id, { role: 'you', text: 'Ana is my accountant and she moved to Melbourne.', private: true });

    await learnFrom(id, deps(scripted([learnedTurn(['Ana is the accountant in Melbourne'], [{ item: 'Ana is the accountant in Melbourne', id: 'm_pub' }])]).model));

    const memory = (await readState(id)).memory;
    expect(active(memory)).toEqual(['Ana is the accountant', 'Ana is the accountant in Melbourne']);
    expect(memory.find((item) => item.text === 'Ana is the accountant in Melbourne')?.private).toBe(true);
  });

  it('replaces a private fact with the new private one, and the new one stays private', async () => {
    const id = await setup();
    await updateState(id, (state) => { state.memory.push({ id: 'm_priv', text: 'Ana is the accountant', at: 1, origin: 'tic', private: true }); });
    await appendEntry(id, { role: 'you', text: 'Ana is now the accountant in Melbourne.', private: true });

    await learnFrom(id, deps(scripted([learnedTurn(['Ana is the accountant in Melbourne'], [{ item: 'Ana is the accountant in Melbourne', id: 'm_priv' }])]).model));

    const memory = (await readState(id)).memory;
    expect(memory.find((item) => item.id === 'm_priv')?.replacedBy).toEqual(expect.any(String));
    expect(memory.find((item) => item.text === 'Ana is the accountant in Melbourne')?.private).toBe(true);
  });
});
