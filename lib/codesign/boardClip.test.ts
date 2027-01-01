import { describe, expect, it } from 'vitest';
import { blankBoard } from './template';
import { CLIP_KEY, CLIP_MAX_CHARS, readClip, writeClip, type Clip } from './boardClip';

function memory(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  } as unknown as Storage;
}

const clip = (extra: Partial<Clip> = {}): Clip => ({ fromDesign: 'd-a', fromBoard: 'board-1', boards: [blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1')], elements: [], assets: {}, ...extra });

describe('copy kept in local storage', () => {
  it('reads back what was copied, as it was, so a paste works in another design and after a reload', () => {
    const store = memory();
    const c = clip({ assets: { abc123def456: { name: 'harbour.jpg', mime: 'image/jpeg' } } });
    expect(writeClip(c, store)).toEqual({ ok: true });
    expect(readClip(store)).toEqual(c);
  });

  it('gives nothing when nothing was copied, and when the stored copy is damaged', () => {
    const store = memory();
    expect(readClip(store)).toBeNull();
    store.setItem(CLIP_KEY, '{not json');
    expect(readClip(store)).toBeNull();
    store.setItem(CLIP_KEY, JSON.stringify({ v: 2, fromDesign: 'd', fromBoard: 'b', boards: [{ id: 'x' }, 'nope'], elements: [] }));
    expect(readClip(store)?.boards).toEqual([]);
  });

  it('says a copy is too big to keep, instead of keeping nothing silently', () => {
    const big = clip({ elements: [{ id: 'x', tag: 'div', style: { background: 'a'.repeat(CLIP_MAX_CHARS) }, children: [] }] });
    expect(writeClip(big, memory())).toEqual({ ok: false, why: 'too-big' });
  });

  it('reports a blocked store', () => {
    expect(writeClip(clip(), null)).toEqual({ ok: false, why: 'blocked' });
    expect(readClip(null)).toBeNull();
  });
});
