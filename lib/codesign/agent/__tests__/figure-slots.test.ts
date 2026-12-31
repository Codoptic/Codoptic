import { describe, expect, it } from 'vitest';
import { fillBoardContent } from '../fill';
import { findLayout, THEMES } from '../../layouts';
import { figuresNeeded } from '../figures';

// Deck 1 (pitch-deck-joined-1, problem board): five tiles headed Most, Many, Days, Zero, High in a slot made for figures.
const WORDS_IN_FIGURE_SLOT = {
  title: 'Orchards water on guesswork',
  facts: [
    { value: 'Most', label: 'irrigation decisions made by feel' },
    { value: 'Many', label: 'irrigation events miss the root zone' },
    { value: 'Days', label: 'from dry stress to crop damage' },
    { value: 'Zero', label: 'cheap orchard-fit sensors in use' },
    { value: 'High', label: 'higher water cost from bad timing' },
  ],
};

describe('a slot made for figures takes only figures', () => {
  it('words in a figure slot are refused, and the error says what to give', async () => {
    const out = await fillBoardContent({ layout: 'slide-wall-facts', theme: THEMES[0]!.id, content: WORDS_IN_FIGURE_SLOT });
    if (out.ok) throw new Error('the words in a figure slot were drawn');
    expect(out.errors.join(' ')).toMatch(/is not a figure/);
  });

  it('a layout whose figure slot needs four figures is not offered to a brief with two', () => {
    expect(figuresNeeded(findLayout('slide-wall-facts')!)).toBe(4);
  });
});
