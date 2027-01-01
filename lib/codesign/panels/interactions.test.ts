import { describe, expect, it } from 'vitest';
import { blankBoard } from '../template';
import type { Board, Design, DesignElement } from '../types';
import { ACTION_CHOICES, added, boardChoices, describe as describePress, elementChoices, fromDraft, removed, whenFrom, EMPTY_DRAFT } from './interactions';

const menu: DesignElement = { id: 'menu', name: 'Menu', tag: 'div', style: {}, children: [] };

function fixture(): { design: Design; board: Board } {
  const first = blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1');
  const second = { ...blankBoard({ label: 'Phone', w: 390, h: 844 }, 'page-1'), id: 'board-2', name: 'Prices' };
  first.root = { ...first.root, children: [{ ...menu }, { id: 'button', tag: 'button', style: {}, children: [] }] };
  second.root = { ...second.root, id: 'root-2' };
  const design: Design = { id: 'd', title: 't', revision: 1, pages: [{ id: 'page-1', name: 'Page 1' }], tokens: [], boards: [first, second] } as unknown as Design;
  return { design, board: first };
}

describe('choices', () => {
  it('lists the screens by name and the other elements of the screen', () => {
    const { design, board } = fixture();
    expect(boardChoices(design).map((c) => c.label)).toEqual(['Phone 1', 'Prices']);
    expect(elementChoices(board, 'button').map((c) => c.value)).toEqual(['menu']);
  });

  it('offers every action a person can pick by hand, and no link to a web address', () => {
    expect(ACTION_CHOICES.map((c) => c.value)).toEqual(['go', 'back', 'show', 'hide', 'toggle', 'set']);
  });
});

describe('fromDraft', () => {
  it('makes a go press to a screen, the same shape the agent writes', () => {
    const { design, board } = fixture();
    expect(fromDraft({ ...EMPTY_DRAFT, board: 'board-2' }, design, board, 'button')).toEqual({
      ok: true,
      interaction: { on: 'press', do: 'go', board: 'board-2' },
    });
  });

  it('says what is missing in plain words', () => {
    const { design, board } = fixture();
    expect(fromDraft({ ...EMPTY_DRAFT, board: '' }, design, board, 'button')).toEqual({ ok: false, reason: 'Choose the screen to go to.' });
    expect(fromDraft({ ...EMPTY_DRAFT, action: 'show', element: 'button' }, design, board, 'button')).toEqual({ ok: false, reason: 'Choose the element on this screen.' });
    expect(fromDraft({ ...EMPTY_DRAFT, action: 'set', state: '1 tab', value: 'prices' }, design, board, 'button')).toEqual({ ok: false, reason: 'Name the state with letters and numbers, such as tab.' });
    expect(fromDraft({ ...EMPTY_DRAFT, action: 'set', state: 'tab', value: '' }, design, board, 'button').ok).toBe(false);
  });

  it('makes show, hide and toggle presses to an element, and a state change', () => {
    const { design, board } = fixture();
    expect(fromDraft({ ...EMPTY_DRAFT, action: 'toggle', element: 'menu' }, design, board, 'button')).toEqual({ ok: true, interaction: { on: 'press', do: 'toggle', element: 'menu' } });
    expect(fromDraft({ ...EMPTY_DRAFT, action: 'set', state: 'tab', value: ' prices ' }, design, board, 'button')).toEqual({ ok: true, interaction: { on: 'press', do: 'set', state: 'tab', value: 'prices' } });
  });

  it('never lets an element show itself', () => {
    const { design, board } = fixture();
    expect(fromDraft({ ...EMPTY_DRAFT, action: 'hide', element: 'button' }, design, board, 'button').ok).toBe(false);
  });
});

describe('adding and taking away', () => {
  it('adds to the list and takes away one, and an empty list is no list', () => {
    const go = { on: 'press' as const, do: 'back' as const };
    expect(added(undefined, go)).toEqual([go]);
    expect(removed([go], 0)).toBeUndefined();
    expect(removed([go, go], 0)).toEqual([go]);
  });
});

describe('describing a press', () => {
  it('names the screen and the element, not their ids', () => {
    const { design, board } = fixture();
    expect(describePress({ on: 'press', do: 'go', board: 'board-2' }, design, board)).toBe('Go to Prices');
    expect(describePress({ on: 'press', do: 'hide', element: 'menu' }, design, board)).toBe('Hide Menu');
    expect(describePress({ on: 'press', do: 'set', state: 'tab', value: 'prices' }, design, board)).toBe('Set tab to prices');
  });
});

describe('showing an element under a state', () => {
  it('is kept for a name and a value, and empty when both are empty', () => {
    expect(whenFrom('', '')).toEqual({ ok: true, when: null });
    expect(whenFrom('tab', 'prices')).toEqual({ ok: true, when: { state: 'tab', is: 'prices' } });
    expect(whenFrom('tab', '')).toEqual({ ok: false, reason: 'Type the value it shows for, up to 60 characters.' });
    expect(whenFrom('1tab', 'x')).toEqual({ ok: false, reason: 'Name the state with letters and numbers, such as tab.' });
  });
});
