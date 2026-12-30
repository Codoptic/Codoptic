import { describe, expect, it } from 'vitest';
import { chartPng, chartSvg } from '../chartSvg';
import { THEMES } from '../themes';

const bar = { type: 'chart' as const, kind: 'bar' as const, title: 'Spend by quarter', categories: ['Q1', 'Q2', 'Q3'], series: [{ name: 'Spend', values: [3000, 4200, 3600] }] };

describe('chart picture', () => {
  it('labels each category and each value, in the theme colours', () => {
    const svg = chartSvg(bar, THEMES.field);
    for (const label of ['Q1', 'Q2', 'Q3', '4,200']) expect(svg).toContain(label);
    expect(svg).toContain(THEMES.field.colors.accent);
  });

  it('renders a PNG at a crisp width', () => {
    const png = chartPng(bar, THEMES.night, 1600);
    expect(png.data.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.width).toBe(1600);
  });

  it('draws a pie as slices with percentages', () => {
    const svg = chartSvg({ type: 'chart', kind: 'pie', categories: ['Beds', 'Soil'], series: [{ name: 'Cost', values: [3, 1] }] }, THEMES.plain);
    expect(svg).toContain('(75%)');
    expect(svg).toContain('<path');
  });
});
