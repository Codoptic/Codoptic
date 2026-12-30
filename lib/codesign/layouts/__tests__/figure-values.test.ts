import { describe, expect, it } from 'vitest';
import { fillLayout, LAYOUTS, findLayout } from '../index';
import { sampleContent } from './samples';

/** The layout that has a figure slot with this name. */
function withSlot(name: string) {
  const layout = LAYOUTS.find((l) => l.slots.some((s) => s.name === name));
  if (!layout) throw new Error(`no layout has ${name}`);
  return layout;
}

describe('figure slots that hold numbers or prices refuse words in the value', () => {
  it('refuses a price list whose price reads "per 100", and says what a price looks like', () => {
    const layout = findLayout('price-list')!;
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content.rows = [{ value: 'per 100', label: 'Sourdough loaf' }, { value: '$6.50', label: 'Croissant' }];
    const r = fillLayout(layout.id, { theme: 'paper-serif', size: 'page', content });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/rows.*value "per 100" is not a figure.*such as 12 or \$12\.50/);
  });

  it('refuses a dashboard figure that reads "count"', () => {
    const layout = withSlot('metric_now');
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content.metric_now = { value: 'count', label: 'Visits this week' };
    const r = fillLayout(layout.id, { theme: 'paper-serif', content });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/metric_now.*value "count" is not a figure/);
  });

  it.each(['$6.50', '12', '+38%', '2.4m', 'A$120', 'from $9', '1,200'])('accepts the figure %s', (value) => {
    const layout = findLayout('price-list')!;
    const content = { ...sampleContent(layout, 'typical', true, false) };
    content.rows = [{ value, label: 'Sourdough loaf' }, { value: '$6.50', label: 'Croissant' }];
    const r = fillLayout(layout.id, { theme: 'paper-serif', size: 'page', content });
    expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
  });

  it('still takes words in a figure slot that is not a number, such as a list of people', () => {
    const layout = findLayout('slide-team')!;
    const content = { ...sampleContent(layout, 'typical', true, false) };
    const r = fillLayout(layout.id, { theme: 'paper-serif', content });
    expect(r.ok, r.ok ? '' : r.errors.join('\n')).toBe(true);
  });
});
