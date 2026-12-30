import { describe, expect, it } from 'vitest';
import type { Design } from '../../types';
import { designContext } from '../context';

function design(): Design {
  return {
    format: 1, id: 'd', title: 'D', revision: 3, pages: [{ id: 'p1', name: 'P' }],
    boards: [{ id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844, root: { id: 'root', tag: 'div', style: {}, children: [] } }],
    notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0,
  };
}

describe('what the model is told about the design', () => {
  it('names the open board, the selection and the elements changed by hand', () => {
    const text = designContext({ design: design(), boardId: 'b1', selectedId: 'title', changedByHand: ['title', 'cta', 'title'] });
    expect(text).toContain('Open board: b1 "Home" (screen, 390 by 844 px).');
    expect(text).toContain('Selected element: title.');
    expect(text).toContain('Changed by hand since you last looked: title, cta. Read the board before you change these.');
  });

  it('says nothing about hand changes when there are none', () => {
    expect(designContext({ design: design(), boardId: 'b1' })).not.toMatch(/Changed by hand/);
  });

  it('caps a long list and says how many were left out', () => {
    const many = Array.from({ length: 45 }, (_, i) => `e${i}`);
    expect(designContext({ design: design(), changedByHand: many })).toMatch(/and 5 more\./);
  });

  it('says so when there are no boards yet', () => {
    const empty = { ...design(), boards: [] };
    expect(designContext({ design: empty })).toBe('The design has no boards yet.');
  });
});
