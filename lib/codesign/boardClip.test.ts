import { describe, expect, it } from 'vitest';
import { blankBoard } from './template';
import { CLIP_KEY, readClip, writeClip } from './boardClip';

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  } as unknown as Storage;
}

describe('board copy kept in local storage', () => {
  it('reads back the boards that were copied, as they were, so a paste works after a reload', () => {
    const store = memory();
    const board = blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1');
    expect(writeClip([board], store)).toBe(true);
    // A reload or another design reads the same storage.
    expect(readClip(store)).toEqual([board]);
  });

  it('gives nothing when nothing was copied, and when the stored copy is damaged', () => {
    const store = memory();
    expect(readClip(store)).toEqual([]);
    store.setItem(CLIP_KEY, '{not json');
    expect(readClip(store)).toEqual([]);
    store.setItem(CLIP_KEY, JSON.stringify({ v: 1, boards: [{ id: 'x' }, 'nope'] }));
    expect(readClip(store)).toEqual([]);
  });

  it('removes the stored copy when an empty copy is written', () => {
    const store = memory();
    writeClip([blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1')], store);
    writeClip([], store);
    expect(store.getItem(CLIP_KEY)).toBeNull();
  });

  it('reports a blocked store instead of failing', () => {
    expect(writeClip([blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1')], null)).toBe(false);
    expect(readClip(null)).toEqual([]);
  });
});
