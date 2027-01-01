// @vitest-environment node
/**
 * V11 point 1: every attribute that can hold words, checked on a real snapshot. Each attribute of a design element is written with
 * a marker word; the test says whether the word reaches the copy. Words in the copy are either listed (title, alt, aria-label,
 * and the value and placeholder of a field that is not on show) or dropped.
 */
import { describe, expect, it } from 'vitest';
import { buildSnapshot } from '../snapshot';
import { descriptionsToReview } from '../descriptions';
import type { Design } from '@/lib/codesign/types';

type Node = { id: string; tag: string; style: Record<string, string>; attrs?: Record<string, string>; children: Array<Node | { text: string }> };

/** Attribute name, and the tag that carries it in the table. */
const CASES: Array<[attr: string, tag: string]> = [
  ['title', 'span'],
  ['alt', 'img'],
  ['aria-label', 'button'],
  ['value', 'input'],
  ['placeholder', 'input'],
  ['data-note', 'div'],
  ['data-sample', 'div'],
  ['data-chart', 'div'],
  ['name', 'input'],
  ['summary', 'div'],
  ['label', 'div'],
  ['content', 'meta'],
];

function designWith(nodes: Node[]): Design {
  return {
    format: 1, id: 'a1'.repeat(8), title: 'Table', revision: 1, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], states: {}, assets: {},
    boards: [{ id: 'bT', name: 'Table board', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 400, root: { id: 'root', tag: 'div', style: {}, children: nodes } }],
  } as unknown as Design;
}

describe('attributes that can hold words, on a real snapshot', () => {
  const nodes: Node[] = CASES.map(([attr, tag], i) => ({
    id: `n${i}`,
    tag,
    style: {},
    attrs: { [attr]: `WORD${attr.replace(/\W/g, '').toUpperCase()}` },
    children: [],
  }));
  const copy = JSON.stringify(buildSnapshot(designWith(nodes), ['bT'], () => null, 1, '').boards[0]!.html);

  it.each(CASES)('%s: reaches the copy only where the table says', (attr) => {
    const marker = `WORD${attr.replace(/\W/g, '').toUpperCase()}`;
    const inCopy = ['title', 'alt', 'aria-label', 'value', 'placeholder'].includes(attr);
    expect(copy.includes(marker)).toBe(inCopy);
  });

  it('title is listed for the owner when no board shows its words; alt and aria-label already were', () => {
    const snapshot = buildSnapshot(designWith(nodes), ['bT'], () => null, 1, '');
    const listed = descriptionsToReview(snapshot);
    expect(listed).toContain('WORDTITLE');
    expect(listed).toContain('WORDALT');
    expect(listed).toContain('WORDARIALABEL');
  });
});
