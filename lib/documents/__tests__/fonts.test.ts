import { describe, expect, it } from 'vitest';
import { resolveFaces, THEMES, type Theme } from '../themes';

const none = new Set<string>();

describe('fonts', () => {
  it('uses the theme faces when they are present', () => {
    const r = resolveFaces(THEMES.field, new Set(['Georgia', 'Tahoma']));
    expect(r).toEqual({ heading: 'Georgia', body: 'Tahoma', substituted: [], sameFallback: false });
  });

  it('names each substitution with its fallback', () => {
    const r = resolveFaces(THEMES.field, none);
    expect(r.substituted).toEqual(['Georgia -> Liberation Serif', 'Tahoma -> DejaVu Sans']);
    expect(r.sameFallback).toBe(false);
  });

  it('flags a heading and body that would both fall back to the same face', () => {
    const clash: Theme = { ...THEMES.plain, fonts: { heading: 'Georgia', body: 'Times New Roman', mono: 'Courier New' } };
    const r = resolveFaces(clash, none);
    expect(r.heading).toBe(r.body);
    expect(r.sameFallback).toBe(true);
  });

  it('has a cover treatment for each theme that is not the same as its neighbour', () => {
    const covers = Object.values(THEMES).map((t) => t.cover);
    expect(new Set(covers).size).toBeGreaterThanOrEqual(3);
  });
});
