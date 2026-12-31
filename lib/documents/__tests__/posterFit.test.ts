import { describe, expect, it } from 'vitest';
import { forgiveDocument } from '../forgiving';
import { checkDocument } from '../check';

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
    expect(report.findings.some((f) => f.check === 'outside' || f.check === 'overflow')).toBe(true);
    expect(report.ok).toBe(false);
  });
  it('passes a poster that already fits', () => {
    const report = checkDocument(flyer([{ type: 'text', text: 'Contact the garden committee.' }], ['Guided walks', 'Seed swap']) as never);
    expect(report.findings).toEqual([]);
  });
});
