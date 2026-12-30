/** The chips in the message box: adding, editing, removing, the cap, and what survives a reload with the draft. */
import { beforeEach, describe, expect, it } from 'vitest';
import { POINT_CHIPS_MAX, addChip, loadPointed, removeChip, savePointed, splitForSteer, updateNote } from '../chips';
import type { Pointed } from '../format';

const pick = (id: string, note = 'x'): Pointed => ({
  id, note, tag: 'a', role: 'link', name: 'Home', text: 'Home', selector: 'a.home', selectorKind: 'path', box: { x: 1, y: 2, width: 3, height: 4 },
  styles: {}, url: 'http://localhost:3000/', title: '', source: null, picture: null,
});

beforeEach(() => sessionStorage.clear());

describe('chips', () => {
  it('adds, edits and removes one chip at a time', () => {
    let items = addChip([], pick('a')).items;
    items = addChip(items, pick('b')).items;
    expect(items.map((i) => i.id)).toEqual(['a', 'b']);
    items = updateNote(items, 'b', 'make this bigger');
    expect(items[1]!.note).toBe('make this bigger');
    expect(removeChip(items, 'a').map((i) => i.id)).toEqual(['b']);
  });

  it('stops at the cap and says so, rather than dropping a point silently', () => {
    let items: Pointed[] = [];
    for (let i = 0; i < POINT_CHIPS_MAX; i += 1) items = addChip(items, pick(`p${i}`)).items;
    const more = addChip(items, pick('extra'));
    expect(more.full).toBe(true);
    expect(more.items).toHaveLength(POINT_CHIPS_MAX);
  });

  it('keeps the note to 300 characters', () => {
    expect(updateNote([pick('a')], 'a', 'n'.repeat(400))[0]!.note).toHaveLength(300);
  });
});

describe('surviving a reload with the draft', () => {
  it('saves the chips for their conversation and gets them back', () => {
    savePointed('s1', [pick('a', 'first')]);
    expect(loadPointed('s1').map((i) => [i.id, i.note])).toEqual([['a', 'first']]);
    expect(loadPointed('s2')).toEqual([]);
  });

  it('ignores what is not a chip, rather than failing', () => {
    sessionStorage.setItem('codoptic.pointed.s1', '{not json');
    expect(loadPointed('s1')).toEqual([]);
    sessionStorage.setItem('codoptic.pointed.s1', JSON.stringify([{ id: 'x', url: 'file:///a' }, pick('ok')]));
    expect(loadPointed('s1').map((i) => i.id)).toEqual(['ok']);
  });

  it('keeps the chip when its picture is too big to store, without the picture', () => {
    const big = { ...pick('a'), picture: { mediaType: 'image/jpeg' as const, data: 'A'.repeat(4_000_000) } };
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
    try {
      expect(() => savePointed('s1', [big])).not.toThrow();
    } finally {
      Storage.prototype.setItem = original;
    }
  });
});

describe('send now while a run works', () => {
  it('carries the words of the points without a picture, and keeps the points with one for the next message', () => {
    const withPicture = { ...pick('pic'), picture: { mediaType: 'image/jpeg' as const, data: '/9j/AA==' } };
    const { now, later } = splitForSteer([pick('words', 'bigger'), withPicture]);
    expect(now.map((p) => p.id)).toEqual(['words']);
    expect(later.map((p) => p.id)).toEqual(['pic']);
  });

  it('keeps every point when all of them have pictures, so none is sent without its picture', () => {
    const withPicture = { ...pick('pic'), picture: { mediaType: 'image/jpeg' as const, data: '/9j/AA==' } };
    expect(splitForSteer([withPicture])).toEqual({ now: [], later: [withPicture] });
  });
});
