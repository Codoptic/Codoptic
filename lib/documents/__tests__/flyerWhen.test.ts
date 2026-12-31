import { describe, expect, it } from 'vitest';
import { codesignSlides, posterDrawnByCodesign } from '../codesignSlides';
import type { DocumentModel } from '../model';

/** Invented open day: the date, time and place, and a call to act, all in short lines Codesign's type layout can hold. */
const shortFlyer: DocumentModel = { kind: 'poster', title: 'Ellery Street Garden Open Day', theme: 'field', pages: [
  { title: 'Ellery Street Garden Open Day', blocks: [
    { type: 'text', text: 'Saturday 14 February 2027 \u2022 9:00 AM' },
    { type: 'text', text: 'Ellery Street Community Garden, 12 Ellery Street' },
    { type: 'text', text: 'Plot sign-up on site.' },
  ] },
] };

/** A flyer whose date line is longer than any Codesign layout holds even at its smallest type: no layout carries the date, so the plain writer draws it. */
const longFlyer: DocumentModel = { kind: 'poster', title: 'Ellery Street Garden Open Day', theme: 'field', pages: [
  { title: 'Ellery Street Garden Open Day', blocks: [
    { type: 'text', text: 'Saturday 14 February 2027 from 9:00 AM until the last plot is planted at dusk, with tours, a seed swap, music for the children, and a long walk round every bed in the garden' },
    { type: 'text', text: 'Ellery Street Community Garden, 12 Ellery Street' },
    { type: 'text', text: 'Plot sign-up on site.' },
  ] },
] };

describe('a flyer keeps its when and where', () => {
  it('lets Codesign draw a short flyer, with the date and place in its words', () => {
    expect(posterDrawnByCodesign(shortFlyer)).toBe(true);
  });

  it('does not let Codesign draw a long flyer that would drop lines, so the plain writer draws it', () => {
    expect(posterDrawnByCodesign(longFlyer)).toBe(false);
  });

  it('reports no Codesign drawing for a long flyer instead of leaving its date out', async () => {
    const r = await codesignSlides(longFlyer, new Map());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join(' ')).toMatch(/carries the date, time, place/);
  });

  it('draws a short flyer with its date on the board', async () => {
    const r = await codesignSlides(shortFlyer, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notes.join(' ')).not.toMatch(/Left out of page 1/);
  }, 240_000);
});
