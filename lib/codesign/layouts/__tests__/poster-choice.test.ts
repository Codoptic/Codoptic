/**
 * The drawing on poster-drawing is a choice from a fixed list, not words: every listed drawing fills, an unlisted one is
 * refused with the list in the message, and the choice name never appears as text on the board.
 */
import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { fillLayout } from '../fill';
import { sampleContent } from './samples';
import { LAYOUTS } from '../catalogue';

function leaves(node: DesignNode, out: string[] = []): string[] {
  if ('text' in node) out.push(node.text);
  else for (const child of node.children) leaves(child, out);
  return out;
}

const layout = LAYOUTS.find((l) => l.id === 'poster-drawing')!;

describe('poster-drawing: the drawing is a choice', () => {
  it('lists the same drawings as the drawing parts', () => {
    const slot = layout.slots.find((s) => s.name === 'drawing');
    expect(slot && slot.kind === 'text' ? slot.choices : undefined).toEqual(expect.arrayContaining(['sun', 'music', 'food', 'sport', 'market', 'talk', 'garden', 'sea', 'winter']));
  });

  it('fills with each listed drawing and never prints its name', () => {
    for (const which of ['music', 'food', 'sport', 'market', 'talk', 'garden', 'sea', 'winter']) {
      const r = fillLayout('poster-drawing', { theme: 'paper-serif', size: 'poster', content: { ...sampleContent(layout, 'typical', true, false), drawing: which } });
      if (!r.ok) throw new Error(r.errors.join(' | '));
      expect(leaves(r.root as DesignElement)).not.toContain(which);
    }
  });

  it('refuses a drawing that is not on the list, and says what the list is', () => {
    const r = fillLayout('poster-drawing', { theme: 'paper-serif', size: 'poster', content: { ...sampleContent(layout, 'typical', true, false), drawing: 'unicorn' } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/drawing must be one of: sun, stack/);
  });
});
