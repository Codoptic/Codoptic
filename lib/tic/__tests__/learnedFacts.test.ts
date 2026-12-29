/** Keep and Forget on facts Tic learned from the person's words: shown under the reply, in use until answered. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { call, scripted, turn, useStateDir } from './adversary-harness';
import { forgetLearned, keepLearned, learnFrom } from '../learn';
import { currentUndo } from '../memoryUndo';
import { performTicAction, TicActionSchema } from '../api';
import { appendEntry, firstTic, readState, readThread, ticFolder, updateState } from '../store';

useStateDir();

const learnedTurn = (...items: string[]) => turn('', [call('l1', 'learned', { items })]);

async function setup() {
  const id = (await firstTic()).id;
  await appendEntry(id, { role: 'you', text: 'I prefer trains to buses.', via: 'mac' });
  await appendEntry(id, { role: 'tic', text: 'Noted for trips.' });
  return id;
}

/** The reply the learned line sits under. */
async function replyOf(id: string) {
  return (await readThread(id)).find((entry) => entry.role === 'tic' && entry.learned?.length);
}

describe('facts are shown under the reply they came with', () => {
  it('attaches each learned fact to the reply after the message, one group per reply', async () => {
    const id = await setup();
    const { model } = scripted([learnedTurn('You prefer trains', 'You commute by rail')]);

    await learnFrom(id, { model });

    const reply = await replyOf(id);
    expect(reply?.text).toBe('Noted for trips.');
    expect(reply?.learned?.map((fact) => fact.text)).toEqual(['You prefer trains', 'You commute by rail']);
    expect(reply?.learned?.every((fact) => fact.decided === undefined)).toBe(true);
  });

  it('keeps a learned fact in use straight away, even when nothing is pressed', async () => {
    const id = await setup();
    const { model } = scripted([learnedTurn('You prefer trains')]);

    await learnFrom(id, { model });

    const state = await readState(id);
    expect(state.memory).toEqual([expect.objectContaining({ text: 'You prefer trains', origin: 'tic' })]);
  });

  it('does not attach a line when no reply exists yet, but still keeps the fact', async () => {
    const id = (await firstTic()).id;
    await appendEntry(id, { role: 'you', text: 'I prefer trains.' });
    const { model } = scripted([learnedTurn('You prefer trains')]);

    expect(await learnFrom(id, { model })).toEqual({ learned: 1 });
    expect((await readState(id)).memory).toHaveLength(1);
    expect((await readThread(id)).some((entry) => entry.learned)).toBe(false);
  });
});

describe('Keep', () => {
  it('marks the fact confirmed in memory and decided on the reply', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const fact = (await replyOf(id))!.learned![0]!;

    await keepLearned(id, fact.id);

    expect((await readState(id)).memory[0]).toEqual(expect.objectContaining({ origin: 'you' }));
    expect((await replyOf(id))!.learned![0]!.decided).toBe('kept');
  });

  it('is safe to press twice', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const fact = (await replyOf(id))!.learned![0]!;

    await keepLearned(id, fact.id);
    await keepLearned(id, fact.id);

    expect((await readState(id)).memory).toHaveLength(1);
  });

  it('says so when the memory has already gone', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const fact = (await replyOf(id))!.learned![0]!;
    await updateState(id, (state) => { state.memory = []; });

    await expect(keepLearned(id, fact.id)).rejects.toThrow(/no longer/);
  });
});

describe('Forget', () => {
  it('removes the memory and shows it as forgotten', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const fact = (await replyOf(id))!.learned![0]!;

    await forgetLearned(id, fact.id);

    expect((await readState(id)).memory).toEqual([]);
    expect((await replyOf(id))!.learned![0]!.decided).toBe('forgotten');
  });

  it('does not learn the same fact again from the same messages', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const fact = (await replyOf(id))!.learned![0]!;
    await forgetLearned(id, fact.id);

    // Pretend the messages are read again, as after a failed run.
    const file = path.join(ticFolder(id), 'learn.json');
    const mark = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify({ ...mark, lastId: null, lastAt: 0, learned: [] }));
    const again = scripted([learnedTurn('You prefer trains')]);

    expect(await learnFrom(id, { model: again.model })).toEqual({ learned: 0 });
    expect((await readState(id)).memory).toEqual([]);
  });

  it('still learns the fact from a different message later', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    await forgetLearned(id, (await replyOf(id))!.learned![0]!.id);
    await appendEntry(id, { role: 'you', text: 'Trains again, always trains.' });

    expect(await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model })).toEqual({ learned: 1 });
  });
});

describe('the actions', () => {
  it('accepts learned.keep and learned.forget from the app and runs them', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const fact = (await replyOf(id))!.learned![0]!;

    expect(TicActionSchema.safeParse({ do: 'learned.keep', tic: id, id: fact.id }).success).toBe(true);
    expect(TicActionSchema.safeParse({ do: 'learned.forget', tic: id, id: 'not valid!' }).success).toBe(false);
    expect(await performTicAction({ do: 'learned.keep', tic: id, id: fact.id }, 'mac')).toEqual({ ok: true });
    expect(await performTicAction({ do: 'learned.keep', tic: id, id: 'm_missing' }, 'mac')).toEqual({ ok: false, error: expect.stringMatching(/not there/) });
  });
});

describe('several facts from one reply', () => {
  it('keeps one fact without touching the others', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains', 'You work in Sydney')]).model });
    const [first, second] = (await replyOf(id))!.learned!;

    await forgetLearned(id, first!.id);
    await keepLearned(id, second!.id);

    const after = (await replyOf(id))!.learned!;
    expect(after.map((fact) => fact.decided)).toEqual(['forgotten', 'kept']);
    expect((await readState(id)).memory.map((item) => item.text)).toEqual(['You work in Sydney']);
  });
});


describe('undo after Forget on a learned fact', () => {
  it('restores the fact, the line goes back to in use, and the dismissal is removed so it can be learned again', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const before = (await readState(id)).memory[0]!;
    const fact = (await replyOf(id))!.learned![0]!;
    await performTicAction({ do: 'learned.forget', tic: id, id: fact.id }, 'mac');
    const token = currentUndo(id)!.token;

    expect(await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac')).toEqual({ ok: true });

    expect((await readState(id)).memory).toEqual([before]);
    expect((await replyOf(id))!.learned![0]!.decided).toBeUndefined();
    // The dismissal from its messages is lifted, so Tic may learn it from them again.
    const mark = JSON.parse(await readFile(path.join(ticFolder(id), 'learn.json'), 'utf8'));
    expect(mark.dismissed ?? []).toEqual([]);
  });

  it('is refused, and changes nothing, when the same words are remembered again meanwhile', async () => {
    const id = await setup();
    await learnFrom(id, { model: scripted([learnedTurn('You prefer trains')]).model });
    const fact = (await replyOf(id))!.learned![0]!;
    await performTicAction({ do: 'learned.forget', tic: id, id: fact.id }, 'mac');
    const token = currentUndo(id)!.token;
    await updateState(id, (state) => { state.memory.push({ id: 'm_again', text: 'You prefer trains', at: 5, origin: 'tic' }); });

    const reply = await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac');

    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/again/) });
    expect((await readState(id)).memory.map((item) => item.id)).toEqual(['m_again']);
    expect((await replyOf(id))!.learned![0]!.decided).toBe('forgotten');
  });
});
