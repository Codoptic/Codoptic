import { describe, expect, it } from 'vitest';
import { codesignSlides, posterDrawnByCodesign, posterPlans } from '../codesignSlides';
import type { Page } from '../model';
import { fitPoster, FLYER_PAPER } from '../posterFit';
import { themeFor } from '../themes';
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
    { type: 'text', text: 'Saturday 14 February 2027 from 9:00 AM until the last plot is planted at dusk, with tours, a seed swap, music for the children, a long walk round every bed in the garden, a picnic on the lawn by the gate, a talk about compost and worms under the big fig tree, and a short concert by the local school choir at four' },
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

/** The garden flyer's words, as the person wrote them. Codesign must draw every one of them, with none moved to the notes. */
const gardenFlyer: DocumentModel = { kind: 'poster', title: 'Ellery Street Garden Open Day', theme: 'field', pages: [
  { title: 'Ellery Street Garden Open Day', blocks: [
    { type: 'heading', text: 'Ellery Street Garden Open Day' },
    { type: 'text', text: 'Saturday 14 February 2027 \u2022 9:00 AM' },
    { type: 'heading', text: 'Come Grow With Us' },
    { type: 'text', text: 'Join us for a community garden open day! Explore the plots, meet fellow gardeners, enjoy refreshments, and sign up for your own garden plot.' },
    { type: 'bullets', items: ['Garden tours every hour', 'Seed swap table \u2014 bring packets to share', "Kids' planting corner", 'Morning tea provided', 'Plot sign-up on site'] },
    { type: 'heading', text: 'Plot Sign-Up' },
    { type: 'table', header: ['Detail', 'Info'], rows: [['Plot size', '3 m \u00D7 3 m'], ['Cost per season', '$40'], ['Includes', 'Water access & communal tools'], ['Bring', 'ID & payment']] },
    { type: 'heading', text: 'Location' },
    { type: 'text', text: 'Ellery Street Community Garden, 12 Ellery Street' },
    { type: 'text', text: 'Email: garden@example.org | Phone: 0400 123 456' },
  ] },
] };

describe('a flyer offers a details layout and keeps every line', () => {
  it('offers poster-details after the programme and before the type-only layout', () => {
    const page = { title: 'Open day', blocks: [
      { type: 'text', text: 'Saturday 14 February 2027, 9am' },
      { type: 'bullets', items: ['Garden tours', 'Seed swap', 'Morning tea'] },
    ] } as Page;
    expect(posterPlans({ ...shortFlyer, title: 'Open day' }, page).map((p) => p.layout)).toEqual(['poster-agenda', 'poster-details', 'poster-type']);
  });

  it('draws the garden flyer with every line: by Codesign with none in the notes, or by the plain writer, which fits it', async () => {
    const r = await codesignSlides(gardenFlyer, new Map());
    if (r.ok) expect(r.notes.join(' ')).not.toMatch(/Left out of page/);
    else expect(fitPoster(gardenFlyer.pages![0]!, themeFor('field'), FLYER_PAPER).fits).toBe(true);
  }, 240_000);

  it('keeps the lead of a flyer whose lead is a long sentence, not in the speaker notes', async () => {
    const cat: DocumentModel = { kind: 'poster', title: 'Lost cat: Biscuit', theme: 'signal', pages: [
      { title: 'Lost cat: Biscuit', blocks: [
        { type: 'text', text: 'Ginger tabby with white paws. Answers to Biscuit.' },
        { type: 'text', text: 'Last seen near the Ellery Street park on Tuesday 3 March 2027 at 6:30 pm.' },
        { type: 'text', text: 'Please call 0412 555 019 or email finder@example.org if you see her.' },
      ] },
    ] };
    expect(posterDrawnByCodesign(cat)).toBe(true);
    const r = await codesignSlides(cat, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notes.join(' ')).not.toMatch(/Left out of page 1/);
  }, 240_000);

  it('never moves a phone number, price or date to the notes, even when nothing holds every line', async () => {
    const crowded: DocumentModel = { kind: 'poster', title: 'Ellery Street Garden Open Day', theme: 'field', pages: [
      { title: 'Ellery Street Garden Open Day', blocks: [
        { type: 'text', text: 'Saturday 14 February 2027, 9:00 AM' },
        ...Array.from({ length: 30 }, (_, i) => ({ type: 'text' as const, text: `Garden bed ${i + 1} is looked after by a group of neighbours who meet there every week to weed, water, plant and share what they have grown with anyone who walks past the gate and says hello.` })),
        { type: 'text', text: 'Call 0400 123 456 to book. Entry is $5.' },
      ] },
    ] };
    const r = await codesignSlides(crowded, new Map());
    if (r.ok) expect(r.notes.join(' ')).not.toMatch(/0400 123 456|14 February|\$5/);
    else expect(r.ok).toBe(false);
  }, 240_000);
});
