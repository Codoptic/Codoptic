/** Undo for a memory saved, edited or forgotten: exact, offered for 10 seconds, and refused when the memory changed again. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStateDir } from './adversary-harness';
import { coreTools } from '../tools/core';
import { forgetMemory, editMemory, ticView } from '../service';
import { performTicAction, TicActionSchema } from '../api';
import { currentUndo, UNDO_MS } from '../memoryUndo';
import { firstTic, readState, updateState } from '../store';
import type { MemoryItem } from '../types';

useStateDir();

afterEach(() => vi.restoreAllMocks());

const ctx = (ticId: string) => ({ ticId, private: false, incognito: false }) as never;
async function remember(ticId: string, text: string) {
  const tool = coreTools().find((item) => item.spec.name === 'remember')!;
  return tool.run({ text }, ctx(ticId) as never);
}
async function seed(ticId: string, item: MemoryItem) {
  await updateState(ticId, (state) => { state.memory.push(item); });
}
const original: MemoryItem = { id: 'm_trains', text: 'You prefer trains', at: 100, origin: 'tic' };

describe('undo after forgetting', () => {
  it('puts the memory back exactly as it was, with the same id, time, origin and privacy', async () => {
    const id = (await firstTic()).id;
    await seed(id, { ...original, private: true });

    await forgetMemory(id, 'm_trains');
    const token = currentUndo(id)!.token;
    expect((await readState(id)).memory).toEqual([]);

    expect(await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac')).toEqual({ ok: true });
    expect((await readState(id)).memory).toEqual([{ ...original, private: true }]);
  });

  it('refuses when the same words were remembered again meanwhile, so nothing is doubled', async () => {
    const id = (await firstTic()).id;
    await seed(id, original);
    await forgetMemory(id, 'm_trains');
    const token = currentUndo(id)!.token;
    // Tic learns the same fact again in the background: that is not a new offer, so the forget can still be taken back.
    await updateState(id, (state) => { state.memory.push({ id: 'm_again', text: 'You prefer trains', at: 200, origin: 'tic' }); });

    const reply = await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac');

    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/again/) });
    expect((await readState(id)).memory.map((item) => item.text)).toEqual(['You prefer trains']);
  });
});

describe('undo after editing', () => {
  it('puts back the old words and origin', async () => {
    const id = (await firstTic()).id;
    await seed(id, original);
    await editMemory(id, 'm_trains', 'You prefer the 7 am train');
    const token = currentUndo(id)!.token;

    expect(await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac')).toEqual({ ok: true });
    expect((await readState(id)).memory).toEqual([original]);
  });

  it('is refused when the memory was changed again after the edit, and changes nothing', async () => {
    const id = (await firstTic()).id;
    await seed(id, original);
    await editMemory(id, 'm_trains', 'You prefer the 7 am train');
    const token = currentUndo(id)!.token;
    // The person changes it again from another place, which is a change with no offer of its own.
    await updateState(id, (state) => { state.memory[0]!.text = 'You prefer the 8 am train'; });

    const reply = await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac');

    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/changed since/) });
    expect((await readState(id)).memory[0]!.text).toBe('You prefer the 8 am train');
  });
});

describe('undo after saving', () => {
  it('takes the new memory away again, and only while it still has the same words', async () => {
    const id = (await firstTic()).id;
    await remember(id, 'Ana is my accountant');
    const token = currentUndo(id)!.token;

    expect(await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac')).toEqual({ ok: true });
    expect((await readState(id)).memory).toEqual([]);
  });

  it('is refused once the saved memory was edited', async () => {
    const id = (await firstTic()).id;
    await remember(id, 'Ana is my accountant');
    const token = currentUndo(id)!.token;
    const saved = (await readState(id)).memory[0]!;
    await updateState(id, (state) => { state.memory.find((item) => item.id === saved.id)!.text = 'Ana is my accountant and friend'; });

    const reply = await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac');

    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/changed since/) });
    expect((await readState(id)).memory[0]!.text).toBe('Ana is my accountant and friend');
  });
});

describe('the window and the single use', () => {
  it('is offered for about 10 seconds and then refused', async () => {
    const id = (await firstTic()).id;
    await seed(id, original);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    await forgetMemory(id, 'm_trains');
    const token = currentUndo(id)!.token;
    expect(UNDO_MS).toBe(10_000);

    vi.spyOn(Date, 'now').mockReturnValue(now + UNDO_MS + 1);

    expect(currentUndo(id)).toBeNull();
    expect(await performTicAction({ do: 'memory.undo', tic: id, token }, 'mac')).toEqual({ ok: false, error: expect.stringMatching(/too late/i) });
    expect((await readState(id)).memory).toEqual([]);
  });

  it('can be used once, and an older offer is replaced by the newest change', async () => {
    const id = (await firstTic()).id;
    await seed(id, original);
    await forgetMemory(id, 'm_trains');
    const first = currentUndo(id)!.token;
    await remember(id, 'Ana is my accountant');
    const second = currentUndo(id)!.token;

    expect(await performTicAction({ do: 'memory.undo', tic: id, token: first }, 'mac')).toMatchObject({ ok: false });
    expect(await performTicAction({ do: 'memory.undo', tic: id, token: second }, 'mac')).toEqual({ ok: true });
    expect(await performTicAction({ do: 'memory.undo', tic: id, token: second }, 'mac')).toMatchObject({ ok: false });
  });
});

describe('the app and the phone', () => {
  it('accepts memory.undo with a token only', () => {
    expect(TicActionSchema.safeParse({ do: 'memory.undo', tic: 'tic_1', token: 'a'.repeat(32) }).success).toBe(true);
    expect(TicActionSchema.safeParse({ do: 'memory.undo', tic: 'tic_1', token: 'not a token' }).success).toBe(false);
  });

  it('shows the offer in the Tic view while it lasts', async () => {
    const id = (await firstTic()).id;
    await remember(id, 'Ana is my accountant');
    const view = await ticView(id);
    expect(view.memoryUndo).toEqual({ token: currentUndo(id)!.token, label: expect.stringContaining('Ana'), expiresIn: expect.any(Number) });
  });
});
