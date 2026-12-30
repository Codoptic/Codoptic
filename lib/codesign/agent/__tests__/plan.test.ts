import { describe, expect, it } from 'vitest';
import { checkPlan } from '../plan';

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

  it('names the field to change when a layout id does not exist', () => {
    const r = checkPlan({ ...deck, boards: [{ ...deck.boards[0], layout: 'slide-cover-fancy' }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/Board 1.*layout.*slide-cover-fancy.*Use one of/);
  });

  it('refuses a layout from another family, and lists the family it must come from', () => {
    const r = checkPlan({ ...deck, boards: [{ name: 'Flyer', purpose: 'Jazz night', layout: 'poster-notice' }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/poster-notice, which is a poster layout.*slide layout/);
  });

  it('refuses the same layout twice in a row on a deck, and suggests another', () => {
    const r = checkPlan({
      ...deck,
      boards: [
        { name: 'A', purpose: 'One', layout: 'slide-giant-word' },
        { name: 'B', purpose: 'Two', layout: 'slide-giant-word' },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/Board 2 uses the same layout as board 1/);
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
    expect(badTheme.ok).toBe(false);
    if (!badTheme.ok) expect(badTheme.errors.join('\n')).toMatch(/There is no theme "neon-nope"/);
  });

  it('keeps the plan to twenty boards at most', () => {
    const boards = Array.from({ length: 21 }, (_, i) => ({ name: `S${i}`, purpose: 'x', layout: i % 2 ? 'slide-giant-word' : 'slide-quote-initials' }));
    const r = checkPlan({ ...deck, boards });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join('\n')).toMatch(/at most 20 boards/);
  });
});
