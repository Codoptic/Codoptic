import { describe, expect, it } from 'vitest';
import { findLayout } from '..';
import { fillLayout } from '../fill';
import { forgiveShape, fromJsonText } from '../forgive';
import type { SlotSpec } from '../types';

const one = { kind: 'figure', name: 'figure', required: true, hint: 'The number and its label.', max: 8, labelMax: 36 } as SlotSpec;
const some = { ...one, name: 'figures', items: [2, 3] } as SlotSpec;

describe('a slot whose shape is off but whose words are all there', () => {
  it.each([
    ['14 paying farms', '14', 'paying farms'],
    ['$2.4m raised to date', '$2.4m', 'raised to date'],
    ['6% more deposits', '6%', 'more deposits'],
    ['4,500+ walks', '4,500+', 'walks'],
    ['Paying farms: 14', '14', 'Paying farms'],
    ['A$120 a visit', 'A$120', 'a visit'],
    ['3 markets', '3', 'markets'],
    ['12 kilometres', '12', 'kilometres'],
    ['18 – hours saved', '18', 'hours saved'],
  ])('reads %s', (text, value, label) => {
    expect(forgiveShape(one, text)).toEqual({ value, label });
    expect(forgiveShape(one, [text])).toEqual({ value, label });
  });

  it('reads a list of such lines, pairs and numbers', () => {
    expect(forgiveShape(some, ['14 farms', ['6%', 'growth'], { value: 9, label: 'staff' }])).toEqual([{ value: '14', label: 'farms' }, { value: '6%', label: 'growth' }, { value: '9', label: 'staff' }]);
    expect(forgiveShape(some, '[{"value":"14","label":"farms"}]')).toEqual([{ value: '14', label: 'farms' }]);
  });

  it('changes nothing it cannot read, and never a line of text', () => {
    for (const text of ['a growing company', '14', '']) expect(forgiveShape(one, text)).toBe(text);
    expect(forgiveShape({ kind: 'text', name: 'title', required: true, hint: '', max: 40 } as SlotSpec, '{"a":1}')).toBe('{"a":1}');
    expect(fromJsonText('{not json}')).toBe('{not json}');
  });

  it('names the slot and what it wants when the shape is beyond reading', () => {
    const layout = findLayout('slide-metric') ?? findLayout('slide-dark-metric')!;
    const slot = layout.slots.find((item) => item.kind === 'figure' && item.required)!;
    const out = fillLayout(layout.id, { theme: 'cobalt', content: { [slot.name]: 'a growing company' } });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.errors.join(' ')).toContain(`${slot.name} has the wrong shape`);
      expect(out.errors.join(' ')).not.toContain('Invalid input');
    }
  });
});
