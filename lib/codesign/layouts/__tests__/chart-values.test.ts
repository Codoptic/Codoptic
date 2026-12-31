import { describe, expect, it } from 'vitest';
import { fillLayout, LAYOUTS } from '../index';
import { sampleContent } from './samples';

/** The first layout with a chart slot, and that slot's name. */
function chartLayout() {
  for (const layout of LAYOUTS) {
    const slot = layout.slots.find((s) => s.kind === 'chart');
    if (slot) return { layout, slot };
  }
  throw new Error('no layout has a chart slot');
}

describe('a chart holds numbers in values and words in labels, in one unit', () => {
  it('refuses a label that is a value, such as "6%", and says where it belongs', () => {
    const { layout, slot } = chartLayout();
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content[slot.name] = { kind: 'bars', labels: ['Jan', '6%', 'Mar'], values: [4, 6, 2.1], unit: '%' };
    const r = fillLayout(layout.id, { theme: 'paper-serif', size: layout.defaultSize, content });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/label "6%" is a value, not a label\. Put numbers in values and words in labels\./);
  });

  it('refuses values written as text such as "6%", and says they must be numbers', () => {
    const { layout, slot } = chartLayout();
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content[slot.name] = { kind: 'bars', labels: ['Jan', 'Feb', 'Mar'], values: ['6%', '2.1%', 'Mar'], unit: '%' };
    const r = fillLayout(layout.id, { theme: 'paper-serif', size: layout.defaultSize, content });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/values must be numbers/);
  });

  it('accepts numbers in one unit with words as labels, and a year as a label', () => {
    const { layout, slot } = chartLayout();
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content[slot.name] = { kind: 'bars', labels: ['Jan', 'Feb', '2024'], values: [6, 2.1, 4], unit: '%' };
    const r = fillLayout(layout.id, { theme: 'paper-serif', size: layout.defaultSize, content });
    expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
  });

  it('refuses a bar or line chart of two unlike figures, and says to show them as figures', () => {
    const { layout, slot } = chartLayout();
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content[slot.name] = { kind: 'bars', labels: ['Deposits', 'Arrears'], values: [6, 2.1], unit: '%' };
    const r = fillLayout(layout.id, { theme: 'paper-serif', size: layout.defaultSize, content });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/needs three or more values of the same measure\. Show two figures as figures instead\./);
  });

  it('refuses a donut with no positive whole to show a part of', () => {
    const { layout, slot } = chartLayout();
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content[slot.name] = { kind: 'donut', labels: ['Yes', 'No'], values: [0, 0], unit: '%' };
    const r = fillLayout(layout.id, { theme: 'paper-serif', size: layout.defaultSize, content });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/needs parts of a whole/);
  });
});
