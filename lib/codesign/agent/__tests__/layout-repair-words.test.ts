/** A candidate layout is only tried when it still shows every word the board had: a slot left out is a lost word. */
import { describe, expect, it } from 'vitest';
import { keepsEveryWord } from '../layout-repair';

const board = {
  title: 'The problem: growers water blind',
  large: 'Growers guess when to water, so most of the water they pay for never reaches the roots of the crop.',
  small_a: 'Dry seasons cost small farms their harvest.',
  small_b: 'Guesswork wastes water and money each season.',
};

describe('a repair keeps every word of the board', () => {
  it('keeps the board when every word is in its slot', () => {
    expect(keepsEveryWord(board, { ...board })).toBe(true);
  });

  it('refuses a layout that leaves a card of words out', () => {
    const { small_b: _left, ...kept } = board;
    expect(keepsEveryWord(board, kept)).toBe(false);
  });

  it('accepts words that moved to another slot, when the text is still shown', () => {
    expect(keepsEveryWord(board, { title: board.title, lead: board.large, body: `${board.small_a} ${board.small_b}` })).toBe(true);
  });

  it('refuses a word that was cut shorter', () => {
    expect(keepsEveryWord(board, { ...board, small_a: 'Dry seasons cost small farms.' })).toBe(false);
  });

  it('reads a figure by its value and label', () => {
    const figure = { figure: { value: '$2.4m', label: 'raised from seed investors' } };
    expect(keepsEveryWord(figure, { metric: { value: '$2.4m', label: 'raised from seed investors' } })).toBe(true);
    expect(keepsEveryWord(figure, { metric: { value: '$2.4m', label: 'raised' } })).toBe(false);
  });
});
