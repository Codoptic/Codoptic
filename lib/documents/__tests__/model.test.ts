import { describe, expect, it } from 'vitest';
import { validateDocument } from '../model';

const deck = (pages: unknown[]) => ({ kind: 'deck', title: 'Plan', theme: 'plain', pages });

describe('validateDocument', () => {
  it('accepts a small deck with a title and a bullet page', () => {
    const doc = deck([
      { layout: 'title', title: 'Plan', blocks: [{ type: 'text', text: 'Quarter one' }] },
      { title: 'Goals', blocks: [{ type: 'bullets', items: ['Ship', 'Measure'] }] },
    ]);
    expect(validateDocument(doc)).toEqual({ ok: true, document: expect.objectContaining({ kind: 'deck' }) });
  });

  it('refuses an unknown kind and an unknown theme', () => {
    const result = validateDocument({ kind: 'slides', title: 'x', theme: 'neon', pages: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(' ')).toMatch(/kind.*theme/s);
  });

  it('refuses a chart whose series length does not match its categories', () => {
    const result = validateDocument(
      deck([{ title: 'Spend', blocks: [{ type: 'chart', kind: 'bar', categories: ['A', 'B'], series: [{ name: 'Cost', values: [1] }] }] }]),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toMatch(/categories/);
  });

  it('refuses a picture that is not PNG or JPEG', () => {
    const result = validateDocument(deck([{ title: 'Pic', blocks: [{ type: 'image', path: '/tmp/a.gif', alt: 'x' }] }]));
    expect(result.ok).toBe(false);
  });

  it('accepts a spreadsheet with a formula and a frozen header', () => {
    const doc = {
      kind: 'sheet',
      title: 'Budget',
      theme: 'plain',
      sheets: [
        {
          name: 'Budget',
          columns: [{ header: 'Item' }, { header: 'Cost', format: 'currency' }],
          rows: [
            ['Venue', 1200],
            ['Food', 450],
            ['Total', { formula: 'SUM(B2:B3)' }],
          ],
          freezeHeader: true,
        },
      ],
    };
    expect(validateDocument(doc).ok).toBe(true);
  });

  it('refuses a formula that is not a plain formula string', () => {
    const doc = {
      kind: 'sheet',
      title: 'Budget',
      theme: 'plain',
      sheets: [{ name: 'Budget', columns: [{ header: 'Cost' }], rows: [[{ formula: '=SUM(' }]] }],
    };
    expect(validateDocument(doc).ok).toBe(false);
  });

  it('refuses a document with no pages or sheets', () => {
    expect(validateDocument(deck([])).ok).toBe(false);
  });

  it('accepts a poster format and refuses an unknown size', () => {
    const good = { kind: 'poster', title: 'Open day', theme: 'night', poster: { size: 'A3', orientation: 'portrait', date: 'Sat 14 March', place: 'Shed 2, Riverside Park' }, pages: [{ title: 'Open day', blocks: [{ type: 'text', text: 'Free tours' }] }] };
    const ok = validateDocument(good);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.document.poster?.size).toBe('A3');
    expect(validateDocument({ ...good, poster: { size: 'A7' } }).ok).toBe(false);
  });
});
