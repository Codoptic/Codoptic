import { describe, expect, it } from 'vitest';
import { BLANK_SIZES, DEFAULT_KIND, EXAMPLES, KIND_CHOICES, blankBoard, filterDesigns, inferKind, kindChoice, kindOps, resolveKind, titleFromPrompt } from './homeModel';

describe('the home choices', () => {
  it('offers the six kinds in plain words, each with a board kind that exists', () => {
    expect(KIND_CHOICES.map((k) => k.label)).toEqual(['Auto', 'Slides', 'Document', 'Web page', 'App screens', 'Poster', 'Social picture']);
    expect(KIND_CHOICES.map((k) => k.board)).toEqual(['screen', 'slide', 'document', 'screen', 'screen', 'poster', 'social']);
    expect(DEFAULT_KIND).toBe('auto');
  });

  it('gives every example a kind that is offered', () => {
    const ids = KIND_CHOICES.map((k) => k.id);
    expect(EXAMPLES.every((e) => ids.includes(e.kind))).toBe(true);
    expect(EXAMPLES.length).toBeGreaterThanOrEqual(4);
  });

  it('falls back to Auto for an unknown id', () => {
    expect(kindChoice('nope').id).toBe('auto');
  });

  it('works the kind out from the words, and an explicit choice wins', () => {
    expect(inferKind('A pitch deck of eight slides for a coffee subscription')).toBe('slide');
    expect(inferKind('A summer festival poster with the line-up')).toBe('poster');
    expect(inferKind('A square post announcing a clean-up')).toBe('social');
    expect(inferKind('A one-page product brief with a risks list')).toBe('document');
    expect(inferKind('A landing page for a local bakery')).toBe('web');
    expect(inferKind('Log-in and sign-up screens for a bike app, phone first')).toBe('app');
    expect(inferKind('Something unclear')).toBe('app');
    expect(resolveKind('poster', 'A landing page for a bakery')).toBe('poster');
    expect(resolveKind('auto', 'A landing page for a bakery')).toBe('web');
  });

  it('makes a web page fluid and an app screen phone-sized; other kinds change nothing', () => {
    const web = kindOps('web', 'board-1');
    expect(web[0]).toEqual({ op: 'board.set', board: 'board-1', set: { fluid: true } });
    const app = kindOps('app', 'board-1');
    expect(app[0]).toEqual({ op: 'board.set', board: 'board-1', set: { w: 390, h: 844 } });
    expect(kindOps('slide', 'board-1')).toEqual([]);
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
