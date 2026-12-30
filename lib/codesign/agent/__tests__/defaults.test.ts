import { describe, expect, it } from 'vitest';
import { applyDefaults } from '../defaults';
import type { DesignElement, Token } from '../../types';

const tokens: Token[] = [
  { name: 'font-body', value: 'Inter, sans-serif', kind: 'font' },
  { name: 'font-display', value: 'Fraunces, serif', kind: 'font' },
  { name: 'colour-ink', value: '#14213d', kind: 'colour' },
  { name: 'colour-paper', value: '#ffffff', kind: 'colour' },
];

describe('board defaults (b)', () => {
  it('gives an unstyled root the body font, ink and paper, and headings the display font and a size', () => {
    const root: DesignElement = { id: 'r', tag: 'div', style: {}, children: [
      { id: 'h', tag: 'h1', style: {}, children: [{ text: 'Soil sensors' }] },
      { id: 'p', tag: 'p', style: {}, children: [{ text: 'Seed-stage precision agriculture.' }] },
    ] };
    applyDefaults(root, tokens);
    expect(root.style['font-family']).toBe('var(--font-body)');
    expect(root.style.color).toBe('var(--colour-ink)');
    expect(root.style.background).toBe('var(--colour-paper)');
    const h = root.children[0] as DesignElement;
    expect(h.style['font-family']).toBe('var(--font-display)');
    expect(h.style['font-size']).toBe('64px');
    expect(h.style['font-weight']).toBe('700');
  });

  it('keeps what the model styled, and reports a token that does not exist', () => {
    const root: DesignElement = { id: 'r', tag: 'div', style: { color: 'var(--colour-brand)' }, children: [] };
    const notes = applyDefaults(root, tokens);
    expect(root.style.color).toBe('var(--colour-brand)');
    expect(notes).toEqual([expect.stringMatching(/--colour-brand, which is not a token/)]);
  });
});
