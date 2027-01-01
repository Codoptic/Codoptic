import { describe, expect, it } from 'vitest';
import { ATTR_SET } from '@/lib/codesign/allow';
import type { DesignNode } from '@/lib/codesign/types';
import { chartElement, chartSpecOf, parseValue, sampleChart, type ChartSpec } from './chart';

/** Every attribute name used under a node, so a chart is never one the server would refuse. */
function attrNames(node: DesignNode): string[] {
  if (!('tag' in node)) return [];
  return [...Object.keys(node.attrs ?? {}), ...node.children.flatMap(attrNames)];
}

const bars: ChartSpec = { kind: 'bars', labels: ['Jan', 'Feb', 'Mar'], values: [12, 18, 9] };

describe('parseValue', () => {
  it('reads a number, with spaces round it', () => {
    expect(parseValue('12')).toBe(12);
    expect(parseValue(' 3.5 ')).toBe(3.5);
    expect(parseValue('-4')).toBe(-4);
  });

  it('refuses what is not a finite number', () => {
    expect(parseValue('')).toBeNull();
    expect(parseValue('twelve')).toBeNull();
    expect(parseValue('12%')).toBeNull();
    expect(parseValue('Infinity')).toBeNull();
  });
});

describe('sampleChart', () => {
  it('starts each kind with four sample values, one per label', () => {
    for (const kind of ['bars', 'line', 'donut'] as const) {
      const spec = sampleChart(kind);
      expect(spec.kind).toBe(kind);
      expect(spec.labels).toHaveLength(4);
      expect(spec.values).toHaveLength(4);
    }
  });
});

describe('chartElement and chartSpecOf', () => {
  it('draws a bar chart that keeps its numbers, so the grid can be read back from the element', () => {
    const el = chartElement('ch1', bars, { x: 40, y: 60 });
    expect(el.tag).toBe('div');
    expect(el.style).toMatchObject({ position: 'absolute', left: '40px', top: '60px' });
    expect(chartSpecOf(el)).toEqual(bars);
    expect(JSON.stringify(el)).toContain('data-chart');
  });

  it('draws a donut from its numbers too, and keeps the kind', () => {
    const donut: ChartSpec = { kind: 'donut', labels: ['A', 'B'], values: [3, 1] };
    const el = chartElement('ch2', donut, { x: 0, y: 0 });
    expect(chartSpecOf(el)).toEqual(donut);
    expect(el.children.length).toBeGreaterThan(0);
  });

  it('reads nothing from an element that is not a chart, or whose numbers are damaged', () => {
    expect(chartSpecOf({})).toBeNull();
    const broken = { id: 'y', tag: 'div' as const, style: {}, attrs: { 'data-chart': '{not json' }, children: [] };
    expect(chartSpecOf(broken)).toBeNull();
    const short = { id: 'z', tag: 'div' as const, style: {}, attrs: { 'data-chart': JSON.stringify({ kind: 'bars', labels: ['a', 'b'], values: [1] }) }, children: [] };
    expect(chartSpecOf(short)).toBeNull();
  });

  it('colours its bars from the design chart colour, and falls back to the accent when the design has none', () => {
    const json = JSON.stringify(chartElement('ch3', bars, { x: 0, y: 0 }));
    expect(json).toContain('var(--colour-chart-1, var(--colour-accent))');
    expect(json).not.toMatch(/var\(--colour-chart-1\)(?!,)/);
  });

  it('uses only attributes the design is allowed to hold, so the server takes the chart', () => {
    for (const kind of ['bars', 'line', 'donut'] as const) {
      const names = attrNames(chartElement('ch4', sampleChart(kind), { x: 0, y: 0 }));
      expect(names.filter((n) => n !== 'data-chart').filter((n) => !ATTR_SET.has(n))).toEqual([]);
    }
  });

  it('gives each donut slice its own colour when the design has no chart colours', () => {
    const json = JSON.stringify(chartElement('ch5', { kind: 'donut', labels: ['A', 'B'], values: [1, 1] }, { x: 0, y: 0 }));
    expect(json).toContain('var(--colour-chart-1, var(--colour-accent))');
    expect(json).toContain('var(--colour-chart-2, var(--colour-accent-2))');
  });
});

/** Every font size in px under a node, so a label on a small board can be checked. */
function fontSizes(node: DesignNode): number[] {
  if (!('tag' in node)) return [];
  const own = node.style['font-size'] ? [parseFloat(node.style['font-size'])] : [];
  return [...own, ...node.children.flatMap(fontSizes)];
}

describe('chart labels on a small board', () => {
  it('keeps every label at least 12 px, even when the chart is scaled down for a phone', () => {
    // A 390 px phone board gives a chart 332 px wide, which is about 0.77 of its drawn 432 px.
    const element = chartElement('chart-1', sampleChart('bars'), { x: 0, y: 0 }, 332 / 432);
    const sizes = fontSizes(element);
    expect(sizes.length).toBeGreaterThan(0);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(12);
  });
});
