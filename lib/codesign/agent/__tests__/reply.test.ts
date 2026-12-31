import { describe, expect, it } from 'vitest';
import { turnReply, turnChanges } from '../reply';
import type { Board, Design } from '../../types';

function board(id: string, name: string, samples?: string[], root = `<div>${name}</div>`): Board {
  return {
    id, name, page: 'p1', x: 0, y: 0, w: 1080, h: 1080, kind: 'social', root: { id: `${id}-root`, tag: 'div', style: {}, children: [{ text: root }] },
    fill: { layout: 'social-announce', theme: 'paper-serif', size: 'square', content: {}, ...(samples ? { samples } : {}) },
  } as unknown as Board;
}

function design(boards: Board[]): Design {
  return { format: 1, id: 'd1', title: 'Demo', revision: 2, pages: [{ id: 'p1', name: 'Page 1' }], boards, notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as unknown as Design;
}

describe('a turn that changed the design ends with a reply', () => {
  it('writes the reply from the boards when the model gives none, and lists the samples in plain words', () => {
    const before = design([board('b1', 'Menu')]);
    const after = design([board('b1', 'Menu'), board('b2', 'Price list', ['Sourdough price'])]);
    const changes = turnChanges(before, after);
    const text = turnReply({ text: '', ...changes });
    expect(text).toMatch(/^Made Price list\./);
    expect(text).toContain('Sample words to replace: Price list (Sourdough price).');
    expect(text).toMatch(/Check the words and figures/);
  });

  it('keeps the model reply and adds the sample line when the model left it out', () => {
    const before = design([]);
    const after = design([board('b1', 'Price list', ['Sourdough price'])]);
    const text = turnReply({ text: 'Your price list is ready.', ...turnChanges(before, after) });
    expect(text.startsWith('Your price list is ready.')).toBe(true);
    expect(text).toContain('Sample words to replace: Price list (Sourdough price).');
  });

  it('names the sample words once, in place of a line the model already wrote', () => {
    const after = design([board('b1', 'Price list', ['Sourdough price'])]);
    const text = turnReply({ text: 'Done. Check these: Price list: Sourdough price (sample words).', ...turnChanges(design([]), after) });
    expect(text.match(/Sourdough price/g)?.length).toBe(1);
    expect(text).not.toContain('Check these');
  });

  it('says what changed on an existing board when no board is new', () => {
    const before = design([board('b1', 'Menu', undefined, 'old')]);
    const after = design([board('b1', 'Menu', undefined, 'new')]);
    const text = turnReply({ text: '', ...turnChanges(before, after) });
    expect(text).toMatch(/^Changed Menu\./);
  });
});

describe('boards that could not be drawn', () => {
  it('are named, with what to do', () => {
    expect(turnReply({ text: 'Here is your deck.', made: ['Cover'], changed: [], samples: [], missing: ['Traction'] })).toContain('Not drawn yet: Traction. Ask for it and I will try again.');
  });
});
