import { describe, expect, it } from 'vitest';
import { fillsBox, suggestionsFor } from './suggestions';

describe('suggestionsFor', () => {
  it('offers three things to ask when nothing is selected', () => {
    const s = suggestionsFor({ boardId: 'b1' });
    expect(s).toHaveLength(3);
    expect(s).toContain('Make the heading bolder');
    expect(s).toContain('Check this board for faults');
  });

  it('offers screen wording for a design of screens', () => {
    expect(suggestionsFor({ boardId: 'b1', kind: 'App screens' })).toContain('Add a second screen that matches');
  });

  it('asks about the selection when something is selected', () => {
    const s = suggestionsFor({ boardId: 'b1', selectedId: 'title' });
    expect(s).toHaveLength(3);
    expect(s).toContain('Make this bolder');
    expect(s).toContain('Check this for faults');
  });
});

describe('suggestions on an empty board', () => {
  it('offers starts that fit the board, with the words left open for the person to finish', () => {
    const slide = suggestionsFor({ boardId: 'b1', boardKind: 'slide', boardEmpty: true });
    expect(slide).toHaveLength(3);
    expect(slide).toContain('Design a title slide about…');
    expect(slide.every((s) => s.endsWith('…'))).toBe(true);
    expect(suggestionsFor({ boardId: 'b1', boardKind: 'screen', boardEmpty: true })).toContain('Design a sign-in screen for…');
    expect(suggestionsFor({ boardId: 'b1', boardKind: 'poster', boardEmpty: true })).toContain('Design a poster for…');
    expect(suggestionsFor({ boardId: 'b1', boardKind: 'document', boardEmpty: true }).some((s) => s.startsWith('Write a one-page'))).toBe(true);
  });

  it('never offers fixes for a board with nothing on it', () => {
    const s = suggestionsFor({ boardId: 'b1', boardKind: 'slide', boardEmpty: true });
    expect(s).not.toContain('Make the heading bolder');
    expect(s.some((x) => /faults/.test(x))).toBe(false);
  });

  it('keeps the fixes for a board with something on it', () => {
    expect(suggestionsFor({ boardId: 'b1', boardKind: 'slide', boardEmpty: false })).toContain('Make the heading bolder');
  });

  it('says which suggestions only fill the box', () => {
    expect(fillsBox('Design a title slide about…')).toBe(true);
    expect(fillsBox('Make the heading bolder')).toBe(false);
  });
});
