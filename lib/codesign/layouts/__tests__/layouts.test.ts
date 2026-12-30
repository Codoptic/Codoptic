import { describe, expect, it } from 'vitest';
import { readHtml, writeHtml } from '../../html';
import type { DesignElement } from '../../types';
import { LAYOUTS, findLayout } from '../catalogue';
import { fillLayout } from '../fill';
import { capacityAt, MAX_STEPS, SIZES } from '../scale';
import type { Family, FillOk, SlotSpec } from '../types';
import { sampleContent, type Variant } from './samples';

const MINIMUM: Record<Family, number> = { slide: 16, report: 3, poster: 5, social: 4, phone: 6, web: 6, dashboard: 2, price: 2, certificate: 2 };

/** Every element with children laid out in a flex or grid box must have children: a container left empty leaves a hole. */
function emptyContainers(root: DesignElement): string[] {
  const out: string[] = [];
  const walk = (e: DesignElement) => {
    const display = e.style.display;
    if ((display === 'flex' || display === 'grid') && e.children.length === 0 && e.id !== 'root') out.push(e.id);
    for (const child of e.children) if ('id' in child) walk(child);
  };
  walk(root);
  return out;
}

function assertWellFormed(filled: FillOk): string[] {
  const html = writeHtml(filled.root);
  const back = readHtml(html);
  return back.dropped.map((d) => `${d.what}: ${d.reason}`);
}

describe('catalogue', () => {
  it('has at least forty-five layouts with unique ids', () => {
    expect(LAYOUTS.length).toBeGreaterThanOrEqual(45);
    expect(new Set(LAYOUTS.map((l) => l.id)).size).toBe(LAYOUTS.length);
  });

  it('has the minimum number of each family', () => {
    for (const [family, min] of Object.entries(MINIMUM)) {
      const n = LAYOUTS.filter((l) => l.family === family).length;
      expect(n, family).toBeGreaterThanOrEqual(min);
    }
  });

  for (const l of LAYOUTS) {
    it(`${l.id}: says what it is for, when not to use it, and has a well-formed slot list`, () => {
      expect(l.purpose.length).toBeGreaterThan(20);
      expect(l.avoidWhen.length).toBeGreaterThan(20);
      expect(l.sizes.length).toBeGreaterThan(0);
      expect(l.sizes).toContain(l.defaultSize);
      for (const s of l.sizes) expect(SIZES[s]).toBeDefined();
      const names = l.slots.map((s) => s.name);
      expect(new Set(names).size).toBe(names.length);
      for (const n of names) expect(n).toMatch(/^[a-z][a-z0-9_]{0,30}$/);
      expect(l.slots.some((s) => s.required)).toBe(true);
      for (const s of l.slots as SlotSpec[]) {
        if (s.kind === 'text') expect(s.max).toBeGreaterThan(0);
        if (s.kind === 'list' || s.kind === 'figure') expect(s.items?.[0] ?? 1).toBeGreaterThanOrEqual(1);
        // Most lists and figures hold at most six items. The phone list and settings screens take up to eight rows (real lists run long).
        const cap = l.id === 'phone-list' || l.id === 'phone-settings' ? 8 : 6;
        if (s.kind === 'list') expect(s.items[1]).toBeLessThanOrEqual(cap);
        if (s.kind === 'figure' && s.items) expect(s.items[1]).toBeLessThanOrEqual(cap);
      }
    });
  }
});

const VARIANTS: Variant[] = ['short', 'typical', 'limit'];

describe('fill: every layout, every size, lengths from short to the limit, with and without optional slots and the picture', () => {
  for (const l of LAYOUTS) {
    it(`${l.id}`, () => {
      const problems: string[] = [];
      for (const size of l.sizes) {
        for (const variant of VARIANTS) {
          for (const [optional, picture] of [[true, true], [false, true], [true, false]] as const) {
            const label = `${size}/${variant}/${optional ? 'all' : 'required'}${picture ? '' : '/no-picture'}`;
            const content = sampleContent(l, variant, optional, picture);
            const r = fillLayout(l.id, { theme: 'paper-serif', size, content });
            if (!r.ok) {
              problems.push(`${label}: ${r.errors.join(' | ')}`);
              continue;
            }
            const dropped = assertWellFormed(r);
            if (dropped.length) problems.push(`${label}: the core dropped ${dropped.join('; ')}`);
            const holes = emptyContainers(r.root);
            if (holes.length) problems.push(`${label}: empty containers ${holes.join(', ')}`);
          }
        }
      }
      expect(problems).toEqual([]);
    });
  }
});

describe('fill: text over its limit steps down, then is refused with the characters to cut', () => {
  const l = findLayout('slide-cover-split')!;
  const title = l.slots.find((s) => s.name === 'title')!;
  if (title.kind !== 'text') throw new Error('title must be text');

  it('two steps down are used, and the step is reported', () => {
    const r = fillLayout(l.id, { theme: 'paper-serif', content: sampleContent(l, 'over2') });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.steps.title).toBe(MAX_STEPS);
  });

  it('one character past the second step is refused, and the message says how many to cut', () => {
    const cap = capacityAt(title.max, MAX_STEPS);
    const text = 'x'.repeat(cap + 7);
    const r = fillLayout(l.id, { theme: 'paper-serif', content: { title: text } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/Cut 7 characters/);
  });

  it('a required slot left out is named, with what it needs', () => {
    const r = fillLayout(l.id, { theme: 'paper-serif', content: {} });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/title is required/);
  });

  it('an unknown slot lists the slots that exist', () => {
    const r = fillLayout(l.id, { theme: 'paper-serif', content: { title: 'Plan', subtile: 'typo' } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toContain('"subtile" is not a slot of slide-cover-split. The slots are: kicker (optional), title (required), subtitle (optional), meta (optional), picture (optional).');
  });

  it('an unknown layout, theme or size each say what to use instead', () => {
    expect(fillLayout('slide-nope', { theme: 'paper-serif', content: {} })).toMatchObject({ ok: false });
    const bad = fillLayout(l.id, { theme: 'no-such-theme', content: { title: 'Plan' } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(' ')).toMatch(/no theme "no-such-theme"/);
    const size = fillLayout(l.id, { theme: 'paper-serif', size: 'phone', content: { title: 'Plan' } });
    expect(size.ok).toBe(false);
    if (!size.ok) expect(size.errors.join(' ')).toMatch(/comes in slide, not "phone"/);
  });

  it('a list with too few items says how many it needs', () => {
    const cmp = findLayout('slide-before-after')!;
    const r = fillLayout(cmp.id, { theme: 'paper-serif', content: { before_label: 'Before', before_items: ['one'], after_label: 'After', after_items: ['x', 'y'] } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toMatch(/before_items needs at least 2 items/);
  });

  it('an empty optional slot is left out and listed as omitted, with nothing drawn for it', () => {
    const r = fillLayout(l.id, { theme: 'paper-serif', content: { title: 'Plan', subtitle: '' } });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.omitted).toContain('subtitle');
      expect(JSON.stringify(r.root)).not.toMatch(/"subtitle"/);
    }
  });
});

describe('fit: every slot has a limit that a type step can use', () => {
  it('no text limit is above 260 characters, so each stays one short paragraph', () => {
    for (const l of LAYOUTS) for (const s of l.slots) if (s.kind === 'text') expect(s.max, `${l.id}.${s.name}`).toBeLessThanOrEqual(260);
  });
});
