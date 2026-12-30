import { describe, expect, it } from 'vitest';
import { BLANK_SIZES, EXAMPLES, KIND_CHOICES, blankBoard, filterDesigns, kindChoice, titleFromPrompt } from './homeModel';

describe('the home choices', () => {
  it('offers the six kinds in plain words, each with a board kind that exists', () => {
    expect(KIND_CHOICES.map((k) => k.label)).toEqual(['Slides', 'Document', 'Web page', 'App screens', 'Poster', 'Social picture']);
    expect(KIND_CHOICES.map((k) => k.board)).toEqual(['slide', 'document', 'screen', 'screen', 'poster', 'social']);
  });

  it('gives every example a kind that is offered', () => {
    const ids = KIND_CHOICES.map((k) => k.id);
    expect(EXAMPLES.every((e) => ids.includes(e.kind))).toBe(true);
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(4);
  });

  it('falls back to the first kind for an unknown id', () => {
    expect(kindChoice('nope').id).toBe('slide');
  });
});

describe('the title and the blank board', () => {
  it('takes up to eight words from the box for the title', () => {
    expect(titleFromPrompt('A landing page for a local bakery, with the menu, opening hours and a visit form.')).toBe('A landing page for a local bakery, with');
    expect(titleFromPrompt('   ')).toBe('Untitled design');
  });

  it('makes a blank board of the chosen size with a paper background and no content', () => {
    const phone = BLANK_SIZES.find((s) => s.id === 'phone')!;
    const board = blankBoard(phone, 'page-1');
    expect([board.w, board.h]).toEqual([390, 844]);
    expect(board.name).toBe('Phone 1');
    expect(board.root.style.background).toBe('var(--colour-paper)');
    expect(board.root.children).toEqual([]);
  });
});

describe('the search on the home list', () => {
  const designs = [{ title: 'Bakery landing page' }, { title: 'Festival poster' }, { title: 'Bakery posters' }];
  it('keeps the designs whose title has every word typed', () => {
    expect(filterDesigns(designs, 'BAKERY post').map((d) => d.title)).toEqual(['Bakery posters']);
    expect(filterDesigns(designs, '  ')).toHaveLength(3);
    expect(filterDesigns(designs, 'nothing')).toEqual([]);
  });
});
