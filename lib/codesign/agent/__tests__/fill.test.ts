import { describe, expect, it } from 'vitest';
import { findLayout } from '../../layouts';
import { sampleContent } from '../../layouts/__tests__/samples';
import type { DesignElement, DesignNode } from '../../types';
import { boardFromFill, contentOfBoard, describeLayout, fillBoardContent, remapContent } from '../fill';

const textOf = (n: DesignNode): string => ('text' in n ? n.text : n.children.map(textOf).join(' '));

function slotsIn(root: DesignElement): string[] {
  const out: string[] = [];
  const walk = (n: DesignNode) => {
    if (!('tag' in n)) return;
    if (n.name) out.push(n.name);
    n.children.forEach(walk);
  };
  walk(root);
  return out;
}

describe('fill_board fills one board from a layout', () => {
  it('fills a layout with sample words and names each slot element after the slot, so the Layers list shows it', async () => {
    const layout = findLayout('slide-giant-word')!;
    const content = sampleContent(layout, 'typical', false, false);
    const r = await fillBoardContent({ layout: layout.id, theme: 'paper-serif', content });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    for (const slot of layout.slots.filter((s) => s.kind === 'text' && content[s.name] !== undefined)) {
      expect(slotsIn(r.root)).toContain(slot.name);
    }
  });

  it('names every missing required slot, so the model fills only that board again', async () => {
    const r = await fillBoardContent({ layout: 'slide-giant-word', theme: 'paper-serif', content: {} });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.length).toBeGreaterThan(0);
    expect(r.errors.join('\n')).toMatch(/is required/);
  });

  it('describes a layout by its slots, with the limit of each text slot, for the model that fills it', () => {
    const text = describeLayout('poster-notice');
    for (const slot of findLayout('poster-notice')!.slots) expect(text).toContain(slot.name);
    expect(text).toMatch(/characters/);
  });

  it('reads the words back from the board, so a later layout switch keeps them and keeps hand edits', async () => {
    const layout = findLayout('slide-giant-word')!;
    const content = sampleContent(layout, 'typical', false, false);
    const r = await fillBoardContent({ layout: layout.id, theme: 'paper-serif', content });
    if (!r.ok) throw new Error('setup: ' + r.errors.join('; '));
    const board = boardFromFill(r, { id: 'b1', name: 'Problem', page: 'p1', x: 0, y: 0, record: { layout: layout.id, theme: 'paper-serif', size: r.size, content } });
    expect(contentOfBoard(board)?.content).toEqual(expect.objectContaining(Object.fromEntries(Object.entries(content).filter(([, v]) => typeof v === 'string'))));

    // A hand edit: the person changes the word's text on the board.
    const edited = structuredClone(board);
    const hit = (function find(n: DesignNode): DesignElement | undefined {
      if (!('tag' in n)) return undefined;
      if (n.name === 'word') return n;
      for (const c of n.children) { const h = find(c); if (h) return h; }
      return undefined;
    })(edited.root);
    expect(hit).toBeDefined();
    if (hit) hit.children = [{ text: 'Frost' }];
    expect(contentOfBoard(edited)?.content.word).toBe('Frost');
    expect(textOf(edited.root)).toContain('Frost');
  });

  it('moves words to the new layout: same names stay, other words fill the new required slots, and what is left is named', () => {
    const from = findLayout('slide-giant-word')!;
    const to = findLayout('social-announce')!;
    const r = remapContent({ word: 'Frost', kicker: 'Problem' }, from, to);
    expect(r.content.title).toBe('Frost');
    expect(r.content.kicker).toBe('Problem');
    expect(r.moved.length).toBeGreaterThan(0);
  });
});
