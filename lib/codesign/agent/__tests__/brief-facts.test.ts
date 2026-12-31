import { describe, expect, it } from 'vitest';
import { briefFacts, missingBriefFacts } from '../brief-facts';
import type { Board, Design, DesignElement } from '../../types';

const BRIEF = 'I need a 5-slide pitch deck for Brightwell Labs, a seed-stage company making soil sensors for orchards. We raised $2.4m, we have 14 paying farms and we are raising the next round.';

function el(id: string, text: string): DesignElement {
  return { id, tag: 'p', style: {}, children: [{ text }] } as DesignElement;
}

function board(id: string, name: string, texts: string[]): Board {
  return {
    id, name, page: 'p1', x: 0, y: 0, w: 1280, h: 720, kind: 'slide',
    root: { id: `${id}-root`, tag: 'div', style: {}, children: texts.map((t, i) => el(`${id}-${i}`, t)) },
  } as unknown as Board;
}

function design(boards: Board[]): Design {
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards, notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as unknown as Design;
}

describe('brief facts: what the person gave', () => {
  it('lists the figures, names and places in the brief, but not the slide count', () => {
    const shown = briefFacts(BRIEF).map((f) => f.shown);
    expect(shown).toEqual(expect.arrayContaining(['$2.4m', '14', 'Brightwell Labs']));
    expect(shown).not.toContain('5');
  });
});

describe('brief facts: each one must reach a board', () => {
  // Deck 2 (pitch-deck-joined-2): the $2.4m appears on no board.
  it('a fact the brief gives that no board holds is missing, and is named', () => {
    const deck2 = design([
      board('b1', 'Problem', ['Growers lose fruit to dry spells', 'Soil moisture is guessed by feel']),
      board('b2', 'Traction', ['14 paying farms', 'Renewals signed for next season']),
      board('b3', 'The Ask', ['Raising the next round', 'Brightwell Labs']),
    ]);
    expect(missingBriefFacts(deck2, BRIEF)).toEqual(['$2.4m']);
  });

  // Deck 3 (pitch-deck-joined-3): the $2.4m was only in the reply, not on a board.
  it('a fact in the reply is not on a board, so it is still missing', () => {
    const deck3 = design([board('b1', 'Traction', ['14 paying farms'])]);
    expect(missingBriefFacts(deck3, BRIEF)).toEqual(expect.arrayContaining(['$2.4m', 'Brightwell Labs']));
  });

  it('the same fact written another way on a board counts as held', () => {
    const held = design([board('b1', 'The Ask', ['We have raised 2.4 million', '14 farms pay us', 'Brightwell Labs'])]);
    expect(missingBriefFacts(held, BRIEF)).toEqual([]);
  });
});
