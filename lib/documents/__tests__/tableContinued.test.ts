/**
 * A table that cannot fit its slide continues on the next slide: the header repeats, the title says "(continued)", and no slide
 * is left with one row. A table that fits stays on one slide, with all its rows drawn inside the slide.
 */
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel } from '../model';
import { checkDrawnFile } from '../../codesign/export/drawnCheck';
import { SOFFICE_CANDIDATES } from '../render';

// The drawn check needs LibreOffice, which is installed on the Mac only: those checks are skipped where it is missing.
const HAS_SOFFICE = SOFFICE_CANDIDATES.some((p) => existsSync(p));

const table = (n: number) => Array.from({ length: n }, (_, i) => [`Invented week ${i + 1}`, `Invented task ${i + 1}`, `$${(i + 1) * 100}`]);
const deckWith = (title: string, n: number): DocumentModel => ({ kind: 'deck', title: 'Schedule (invented)', theme: 'plain', pages: [
  { title: 'Schedule (invented)', blocks: [{ type: 'text', text: 'Invented cover' }] },
  { title, blocks: [{ type: 'table', header: ['Week', 'Task', 'Cost'], rows: table(n) }] },
] });

/** The text of each slide, in order, as one string per slide. */
async function slideTexts(file: Buffer): Promise<string[]> {
  const zip = await unzipper.Open.buffer(file);
  const files = zip.files.filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.path)).sort((a, b) => Number(a.path.match(/\d+/)![0]) - Number(b.path.match(/\d+/)![0]));
  return Promise.all(files.map(async (f) => [...(await f.buffer()).toString('utf8').matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' ')));
}

describe('a table that cannot fit its slide', () => {
  it('keeps ten rows on one slide under a one-line title, with every row inside the slide', async () => {
    const out = await codesignSlides(deckWith('Season schedule', 10), new Map());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.notes.join(' ')).not.toContain('still has');
    const slides = await slideTexts(out.bytes);
    expect(slides.length).toBe(2);
    expect(slides[1]).toContain('Invented week 10');
    expect(slides[1]).not.toContain('(continued)');
  }, 240_000);

  it.skipIf(!HAS_SOFFICE)('draws the ten rows with no overlapping words and no words off the page', async () => {
    const out = await codesignSlides(deckWith('Season schedule', 10), new Map());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.notes.join(' ')).not.toContain('still has');
    expect(await checkDrawnFile(new Uint8Array(out.bytes), 'ten.pptx')).toEqual([]);
  }, 240_000);

  it('continues an eleven-row table on a second slide with its header and "(continued)", never one row alone', async () => {
    const out = await codesignSlides(deckWith('Season schedule', 11), new Map());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const slides = await slideTexts(out.bytes);
    expect(slides.length).toBe(3);
    const [first, second] = [slides[1]!, slides[2]!];
    expect(first).toContain('Invented week 1 ');
    expect(first).not.toContain('(continued)');
    expect(second).toContain('Season schedule (continued)');
    expect(second).toContain('Week Task Cost');
    expect(second).toContain('Invented week 11');
    expect(second.match(/Invented week \d+/g)?.length).toBeGreaterThanOrEqual(2);
  }, 240_000);

  it.skipIf(!HAS_SOFFICE)('draws the continued table with no overlapping words and no words off the page', async () => {
    const out = await codesignSlides(deckWith('Season schedule', 11), new Map());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.notes.join(' ')).not.toContain('still has');
    expect(await checkDrawnFile(new Uint8Array(out.bytes), 'eleven.pptx')).toEqual([]);
  }, 240_000);
});
