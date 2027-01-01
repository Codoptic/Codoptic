import { describe, expect, it } from 'vitest';
import { blankBoard } from '../template';
import { contrastNote } from './contrastNote';
import { presetOf, sizeOps, type SizePreset } from './boardSize';

const PRESETS: SizePreset[] = [
  { id: 'phone', label: 'Phone', w: 390, h: 844, kind: 'screen' },
  { id: 'slide', label: 'Slide 16:9', w: 1920, h: 1080, kind: 'slide' },
];

describe('sizeOps', () => {
  it('changes the board and its paper together, and names the preset kind', () => {
    const board = blankBoard({ label: 'Desktop', w: 1440, h: 900, kind: 'screen' }, 'page-1');
    expect(sizeOps(board, PRESETS[1]!)).toEqual([
      { op: 'board.set', board: 'board-1', set: { w: 1920, h: 1080, kind: 'slide' } },
      { op: 'style', board: 'board-1', id: 'root', set: { width: '1920px', height: '1080px' } },
    ]);
  });

  it('finds the preset a board already has, and none for another size', () => {
    const board = blankBoard({ label: 'Phone', w: 390, h: 844, kind: 'screen' }, 'page-1');
    expect(presetOf(board, PRESETS)?.id).toBe('phone');
    expect(presetOf({ w: 500, h: 500 }, PRESETS)).toBeUndefined();
  });
});

describe('contrastNote', () => {
  it('says the ratio and whether small text passes, in plain words', () => {
    expect(contrastNote('#000000', '#ffffff', [])).toBe('Contrast 21.0:1 on its background. Good for small text.');
    expect(contrastNote('#767676', '#ffffff', [])).toBe('Contrast 4.5:1 on its background. Good for small text.');
    expect(contrastNote('#999999', '#ffffff', [])).toBe('Contrast 2.8:1 on its background. Too low to read; small text needs 4.5:1.');
  });

  it('says nothing when a colour cannot be read, so the field is not judged on a guess', () => {
    expect(contrastNote(undefined, '#ffffff', [])).toBeNull();
    expect(contrastNote('#000000', 'linear-gradient(red, blue)', [])).toBeNull();
  });
});
