import { describe, expect, it } from 'vitest';
import { forgiveDocument } from '../forgiving';
import { checkDocument } from '../check';
import { fitPoster, POSTER_FLOOR_PT } from '../posterFit';
import { themeFor } from '../themes';
import { posterSize } from '../layout';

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
