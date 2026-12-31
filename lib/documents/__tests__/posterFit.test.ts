import { describe, expect, it } from 'vitest';
import { forgiveDocument } from '../forgiving';
import { checkDocument } from '../check';
import { fitPoster, POSTER_FLOOR_PT } from '../posterFit';
import { themeFor } from '../themes';
import { boxProblems, posterSize, textHeight } from '../layout';

const bullets = Array.from({ length: 5 }, (_, i) => `Guided garden walk number ${i + 1} with a long description of what happens there`);
const flyer = (extra: unknown[], items: string[] = bullets) =>
  forgiveDocument({
    kind: 'poster',
    title: 'Garden flyer',
    theme: 'field',
    pages: [{ title: 'Open Day', blocks: [{ type: 'heading', text: 'Community open day' }, { type: 'text', text: 'Join us for a morning in the garden with tours and a seed swap.' }, { type: 'bullets', items }, ...extra] }],
  });

describe('poster layout fit', () => {
  it('finds content that runs past the bottom edge of a poster without a paper size', () => {
    const big = Array.from({ length: 6 }, (_, i) => ({ type: 'text', text: `Paragraph ${i} ` + 'words '.repeat(60) }));
    const report = checkDocument(flyer(big) as never);
    const fit = report.findings.find((f) => f.check === 'poster-fit');
    expect(fit?.detail).toMatch(/shorten .* by about \d+ words/);
    expect(report.ok).toBe(false);
  });
  it('passes a poster that already fits', () => {
    const report = checkDocument(flyer([{ type: 'text', text: 'Contact the garden committee.' }], ['Guided walks', 'Seed swap']) as never);
    expect(report.findings).toEqual([]);
  });
});

describe('poster fit steps', () => {
  const theme = themeFor('field');
  const page = (n: number) => ({ title: 'Open day', blocks: [{ type: 'text', text: Array.from({ length: n }, (_, i) => `Line ${i} of the notice`).join(' ') }] }) as never;
  const fmt = { size: 'A4', orientation: 'portrait' } as never;
  it('keeps a short poster on one column at its own size', () => {
    expect(fitPoster(page(5), theme, fmt).variant).toBe('gap 1');
  });
  it('shrinks text in steps but keeps it at the floor or above', () => {
    const blocks = Array.from({ length: 4 }, (_, b) => ({ type: 'text', text: Array.from({ length: 16 }, (_, i) => `Item ${b} word ${i}`).join(' ') }));
    const fit = fitPoster({ title: 'Open day', blocks } as never, theme, fmt);
    expect(fit.fits).toBe(true);
    expect(fit.variant).toMatch(/^text /);
    const body = fit.boxes.filter((b) => b.role === 'text');
    expect(Math.min(...body.map((b) => b.size))).toBeGreaterThanOrEqual(Math.round(POSTER_FLOOR_PT * posterSize(fmt).scale) - 1);
  });
  it('reaches the two-column step when shrinking alone is not enough', () => {
    const blocks = Array.from({ length: 8 }, (_, b) => ({ type: 'text', text: Array.from({ length: 16 }, (_, i) => `Item ${b} word ${i}`).join(' ') }));
    const fit = fitPoster({ title: 'Open day', blocks } as never, theme, fmt);
    expect(fit.variant).toMatch(/two columns/);
    expect(fit.fits).toBe(false);
  });
  it('names a block and words to cut when nothing fits at the floor', () => {
    const fit = fitPoster(page(900), theme, fmt);
    expect(fit.fits).toBe(false);
    expect(fit.over?.words).toBeGreaterThan(0);
  });
});

/** The garden flyer's words, as the person wrote them: its table and its date are the lines the plain writer used to lose. */
const gardenPage = {
  title: 'Ellery Street Garden Open Day',
  blocks: [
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
  ],
} as never;

describe('the plain writer keeps its lines apart', () => {
  const theme = themeFor('field');
  const fmt = { size: 'A4', orientation: 'portrait' } as never;
  it('measures a table by its wrapped rows, so the block after it starts below the table', () => {
    const fit = fitPoster(gardenPage, theme, fmt);
    const table = fit.boxes.find((b) => b.block === 6);
    const location = fit.boxes.find((b) => b.block === 7);
    expect(table && location).toBeTruthy();
    // In the same column, the block after a table starts below it. Across two columns the test does not apply.
    if (Math.abs(location!.x - table!.x) < 0.01) expect(table!.y + table!.h).toBeLessThanOrEqual(location!.y + 0.01);
    expect(boxProblems(fit.boxes, 8.27, 11.69).filter((p) => p.kind === 'overlap')).toEqual([]);
  });
  it('gives a table the height its wrapped rows take, so words after it cannot land on its last row', () => {
    const fit = fitPoster(gardenPage, theme, fmt);
    const table = fit.boxes.find((b) => b.block === 6)!;
    const cols = 2;
    const margin = 0.16;
    const colW = (table.w / cols) - margin;
    const rowsNeeded = [['Detail', 'Info'], ['Plot size', '3 m \u00D7 3 m'], ['Cost per season', '$40'], ['Includes', 'Water access & communal tools'], ['Bring', 'ID & payment']]
      .map((row) => Math.max(...row.map((cell) => textHeight(cell, colW, table.size))) + margin);
    const needed = rowsNeeded.reduce((n, h) => n + h, 0);
    expect(table.h).toBeGreaterThanOrEqual(needed - 0.01);
  });
  it('sets the date and time large, directly under the title', () => {
    const fit = fitPoster(gardenPage, theme, fmt);
    const title = fit.boxes.find((b) => b.role === 'title' && b.block === undefined);
    const when = fit.boxes.find((b) => b.block === 1);
    const lead = fit.boxes.find((b) => b.block === 3);
    expect(when && lead && title).toBeTruthy();
    expect(when!.size).toBeGreaterThanOrEqual(lead!.size * 1.5);
    expect(when!.y).toBeLessThan(lead!.y);
    expect(when!.y).toBeLessThanOrEqual(title!.y + title!.h + 0.6);
  });
});
