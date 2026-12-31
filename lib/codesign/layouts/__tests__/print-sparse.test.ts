/**
 * Print layouts with little content: rows keep their natural height, the cover and the award fill their page on purpose,
 * the report chart takes the page's width, and the memo is a short letter with its date, sender and closing rule.
 * These rules read the built tree for the least content each layout may be given (required slots only, short words).
 */
import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import { fitSize } from '../families/print';
import type { FillOk, Layout } from '../types';
import { sampleContent } from './samples';

function leastTree(id: string, size?: string): DesignElement {
  const l: Layout = findLayout(id)!;
  const r = fillLayout(l.id, { theme: 'paper-serif', size: (size ?? l.defaultSize) as never, content: sampleContent(l, 'short', false, false) });
  if (!r.ok) throw new Error(r.errors.join(' | '));
  return (r as FillOk).root;
}

function nodes(root: DesignElement): DesignElement[] {
  const out: DesignElement[] = [];
  const walk = (e: DesignElement) => {
    out.push(e);
    for (const child of e.children as DesignNode[]) if ('id' in child) walk(child);
  };
  walk(root);
  return out;
}

function byId(root: DesignElement, id: string): DesignElement | undefined {
  return nodes(root).find((e) => e.id === id);
}

/** The font size in px of an element, or NaN when it has none. */
const sizeOf = (e: DesignElement | undefined) => Number.parseFloat(e?.style['font-size'] ?? 'NaN');

describe('print: rows keep a natural height', () => {
  it.each(['price-list', 'price-menu', 'report-closing'])('%s has no row stretched to fill the page', (id) => {
    const rows = nodes(leastTree(id)).filter((e) => /^(price-|step-|left-|right-)/.test(e.id) && e.style.display === 'flex');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.style.flex ?? '').not.toMatch(/^1/);
  });

  it('price-list takes a list of two rows, which is enough to read as a list', () => {
    const slot = findLayout('price-list')!.slots.find((s) => s.name === 'rows') as { rows: [number, number] };
    expect(slot.rows[0]).toBe(2);
  });

  it('price-list with the fewest rows sets them larger than the table text', () => {
    const item = byId(leastTree('price-list'), 'price-0-0-item');
    expect(sizeOf(item)).toBeGreaterThanOrEqual(18);
  });
});

describe('print: pages with little content are deliberate', () => {
  it('report-cover fills its whole page with the colour panel', () => {
    const field = byId(leastTree('report-cover'), 'field');
    expect(field?.style.height).toBe('1123px');
  });

  it('report-cover sets its title large, and needs only a title and a subtitle: the date is optional', () => {
    const l = findLayout('report-cover')!;
    const required = l.slots.filter((s) => s.required).map((s) => s.name);
    expect(required).toEqual(expect.arrayContaining(['title', 'subtitle']));
    expect(required).not.toContain('meta');
    expect(sizeOf(byId(leastTree('report-cover'), 'title'))).toBeGreaterThanOrEqual(96);
  });

  it('report-chart draws its chart across the page with labels a reader can read', () => {
    const tree = leastTree('report-chart');
    expect(byId(tree, 'chart')?.style.width).toBe('100%');
    expect(sizeOf(byId(tree, 'chart-label-0'))).toBeGreaterThanOrEqual(14);
  });

  it('report-summary and report-text need only their writing: the chart and the pull quote are optional', () => {
    const summary = findLayout('report-summary')!;
    expect(summary.slots.find((s) => s.name === 'chart')!.required).toBe(false);
    expect(summary.slots.find((s) => s.name === 'commentary')!.required).toBe(true);
    const text = findLayout('report-text')!;
    expect(text.slots.find((s) => s.name === 'lead')!.required).toBe(true);
    expect(text.slots.find((s) => s.name === 'pull')!.required).toBe(false);
  });

  it('report-memo is a short letter: a closing rule, with its date and sender optional', () => {
    const memo = findLayout('report-memo')!;
    expect(memo.slots.find((s) => s.name === 'commentary')!.required).toBe(true);
    expect(memo.slots.find((s) => s.name === 'kicker')!.required).toBe(false);
    expect(memo.slots.find((s) => s.name === 'period')!.required).toBe(false);
    const tree = leastTree('report-memo');
    expect(byId(tree, 'closing-rule')).toBeDefined();
  });
});

describe('print: certificates sit together and are set large', () => {
  it('certificate-award leaves out the signer line when no date or signer is given', () => {
    expect(byId(leastTree('certificate-award'), 'signer')).toBeUndefined();
  });

  it('certificate-award has a colour band and a large name', () => {
    const tree = leastTree('certificate-award');
    expect(byId(tree, 'band')?.style.background).toMatch(/colour-accent/);
    expect(sizeOf(byId(tree, 'name'))).toBeGreaterThanOrEqual(72);
  });

  it.each([['certificate-classic', 'page-landscape'], ['certificate-classic', 'page']])('%s at %s holds its group together in the frame', (id, size) => {
    const frame = byId(leastTree(id, size), 'frame');
    expect(frame?.style['justify-content']).toBe('center');
  });

  it.each([['certificate-classic', 'page-landscape'], ['certificate-classic', 'page']])('%s at %s sets its name large', (id, size) => {
    expect(sizeOf(byId(leastTree(id, size), 'name'))).toBeGreaterThanOrEqual(64);
  });
});

describe('print: a title is sized so that no word runs past the edge', () => {
  it('steps down when the longest word is wider than the line, even if the characters fit in three lines', () => {
    // One unbroken word of 14 characters at 160 px is about 1232 px: it cannot sit on a 682 px line whatever the line count.
    expect(fitSize('Supercalifragil', 682, [160, 96, 64, 48])).toBeLessThan(160);
  });
});

describe('print: a headline keeps its last two words together when it is sized', () => {
  it('counts the tied pair as one word, so it cannot run past the line', () => {
    // "in seconds" is tied on one line by the headline, and must fit the width at the size chosen.
    const size = fitSize('Unlock a bike near you in seconds', 682, [160, 144, 128, 112, 96, 80, 64, 56], 4);
    expect('in seconds'.length * 0.55 * size).toBeLessThanOrEqual(682);
  });
});
