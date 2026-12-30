/**
 * Table cells on slides: a text column reads left, a figure column reads right with its header, and each cell has room
 * above and below so a rule never touches its words.
 */
import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { fillLayout } from '../fill';

const isEl = (n: DesignNode): n is DesignElement => 'tag' in n;
const every = (e: DesignElement, out: DesignElement[] = []): DesignElement[] => {
  out.push(e);
  for (const c of e.children) if (isEl(c)) every(c, out);
  return out;
};

describe('slide table cells', () => {
  const r = fillLayout('slide-table', {
    theme: 'plain-corporate',
    size: 'slide',
    content: { kicker: 'Money', title: 'Costs', table: { columns: ['Item', 'Owner', 'Cost'], rows: [['Beds', 'Crew one', '$7,200'], ['Tank', 'Crew two', '$2,400']] }, source: '' },
  });
  if (!r.ok) throw new Error(r.errors.join(' | '));
  const cells = every(r.root).filter((e) => e.tag === 'th' || e.tag === 'td');
  const at = (text: string) => cells.find((c) => c.children.some((k) => !isEl(k) && k.text === text)) ?? cells[0]!;

  it('reads a text column left, including its header', () => {
    expect(at('Owner').style['text-align']).toBe('left');
    expect(at('Crew one').style['text-align']).toBe('left');
  });

  it('reads a figure column right, including its header', () => {
    expect(at('Cost').style['text-align']).toBe('right');
    expect(at('$7,200').style['text-align']).toBe('right');
  });

  it('gives every cell room above and below its words', () => {
    for (const c of cells) {
      const parts = (c.style['padding'] ?? '').split(' ');
      expect(parts[0]).toBe(parts[2]);
      expect(parseFloat(parts[0] ?? '0')).toBeGreaterThanOrEqual(14);
    }
  });
});
