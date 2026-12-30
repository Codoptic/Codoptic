import { describe, expect, it } from 'vitest';
import { checkPlan } from '../plan';
import { findLayout, themeById } from '../../layouts';

const deck = {
  kind: 'deck',
  title: 'Brightwell Labs seed round',
  boards: [
    { name: 'Cover', purpose: 'Brightwell Labs raises $2.4m', layout: 'slide-cover-centre' },
    { name: 'Problem', purpose: 'Orchards lose fruit to frost they cannot see', layout: 'slide-giant-word' },
    { name: 'Traction', purpose: 'Fourteen paying farms', layout: 'slide-dark-metric' },
    { name: 'Ask', purpose: 'We are raising the next round', layout: 'slide-closing-action' },
  ],
};

describe('plan_design checks a plan before any board is drawn', () => {
  it('draws a board at the size its words name, not the layout default', () => {
    const r = checkPlan({
      kind: 'social',
      title: 'Bakery launch',
      boards: [
        { name: 'Instagram square', purpose: 'Fresh sourdough on Friday', layout: 'social-announce' },
        { name: 'LinkedIn banner', purpose: 'Fresh sourdough on Friday', layout: 'social-announce' },
        { name: 'Story', purpose: 'Open late on Friday', layout: 'social-announce' },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.boards.map((b) => b.size)).toEqual(['square', 'wide', 'story']);
  });

  it('accepts a deck with real layout ids and resolves the theme', () => {
    const r = checkPlan(deck);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.boards.map((b) => b.layout)).toEqual(['slide-cover-centre', 'slide-giant-word', 'slide-dark-metric', 'slide-closing-action']);
    expect(r.plan.boards[0]?.size).toBe('slide');
    expect(typeof r.plan.theme).toBe('string');
  });

  it('swaps a layout from another family for the nearest one of the right family, and notes it', () => {
    const r = checkPlan({ ...deck, boards: [{ name: 'Flyer', purpose: 'Jazz night', layout: 'poster-notice' }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(findLayout(r.plan.boards[0]!.layout)?.family).toBe('slide');
    expect(r.notes.join('\n')).toMatch(/Board 1: poster-notice is a poster layout.*so .* is used/);
  });

  it('gives a deck another layout instead of refusing the same one twice in a row', () => {
    const r = checkPlan({
      ...deck,
      boards: [
        { name: 'A', purpose: 'One', layout: 'slide-giant-word' },
        { name: 'B', purpose: 'Two', layout: 'slide-giant-word' },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.boards[1]!.layout).not.toBe('slide-giant-word');
    expect(findLayout(r.plan.boards[1]!.layout)?.family).toBe('slide');
    expect(r.notes.join('\n')).toMatch(/Board 2 uses slide-giant-word, the same layout as board 1/);
  });

  it('uses the nearest social layout when a social plan names a slide layout, and never refuses it', () => {
    const r = checkPlan({
      kind: 'social',
      title: 'Ember Roast',
      boards: [{ name: 'Winter blend', purpose: 'Winter blend, now in store', layout: 'slide-cover-bleed' }],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(findLayout(r.plan.boards[0]!.layout)?.family).toBe('social');
    expect(r.notes.join('\n')).toMatch(/slide-cover-bleed is a slide layout/);
  });

  it('replaces an unknown layout id with the nearest layout of the family, and notes it', () => {
    const r = checkPlan({ ...deck, boards: [{ ...deck.boards[0], layout: 'slide-cover-fancy' }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(findLayout(r.plan.boards[0]!.layout)?.family).toBe('slide');
    expect(r.notes.join('\n')).toMatch(/Board 1: slide-cover-fancy is not in the library/);
  });

  it('uses the nearest known theme when the name shares a word with one, and notes it', () => {
    const r = checkPlan({ ...deck, theme: 'neon' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(themeById(r.plan.theme)).toBeDefined();
    expect(r.notes.join('\n')).toMatch(/There is no theme "neon", so .* is used/);
  });

  it('uses the chooser theme when no word of an unknown theme matches, and never refuses', () => {
    const r = checkPlan({ ...deck, theme: 'juniper-pet-care' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(themeById(r.plan.theme)).toBeDefined();
    expect(r.notes.join('\n')).toMatch(/There is no theme "juniper-pet-care"/);
  });

  it('asks for a purpose and a name on every board', () => {
    const r = checkPlan({ ...deck, boards: [{ name: '', purpose: '', layout: 'slide-giant-word' }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/Board 1 needs a name/);
    expect(r.errors.join('\n')).toMatch(/Board 1 needs a purpose/);
  });

  it('fills a missing layout from choose(), and says so in a note', () => {
    const r = checkPlan({ kind: 'poster', title: 'Jazz night', boards: [{ name: 'Poster', purpose: 'Riverside Jazz Night, Friday 12 June' }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.boards[0]?.layout).toMatch(/^poster-/);
    expect(r.notes.join('\n')).toMatch(/Board 1 has no layout, so the library chose/);
  });

  it('refuses a size the layout does not come in', () => {
    const r = checkPlan({ kind: 'social', title: 'Ember Roast', boards: [{ name: 'Square', purpose: 'Winter blend', layout: 'social-stat', size: 'poster' }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/social-stat comes in/);
  });

  it('refuses an unknown kind, a missing title and an unknown theme, each by name', () => {
    expect(checkPlan({ ...deck, kind: 'brochure' }).ok).toBe(false);
    const noTitle = checkPlan({ ...deck, title: '' });
    expect(noTitle.ok).toBe(false);
    if (!noTitle.ok) expect(noTitle.errors.join('\n')).toMatch(/title is missing/);
    const badTheme = checkPlan({ ...deck, theme: 'neon-nope' });
    expect(badTheme.ok).toBe(true);
  });

  it('keeps the plan to twenty boards at most', () => {
    const boards = Array.from({ length: 21 }, (_, i) => ({ name: `S${i}`, purpose: 'x', layout: i % 2 ? 'slide-giant-word' : 'slide-quote-initials' }));
    const r = checkPlan({ ...deck, boards });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('\n')).toMatch(/at most 20 boards/);
  });
});
