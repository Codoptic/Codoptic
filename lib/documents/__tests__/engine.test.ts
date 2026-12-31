import { sidecarPath } from '../sidecar';
import { describe, expect, it, beforeAll } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { PNG } from 'pngjs';
import { checkDocument, contrastRatio } from '../check';
import { chooseLayout, pageBoxes, boxProblems, textHeight } from '../layout';
import { pictureSize } from '../image';
import { columnLetter } from '../columnLetter';
import { createDocument, changePage, freshPath, safeName } from '../index';
import { THEMES } from '../themes';
import type { DocumentModel } from '../model';

let dir: string;
let picture: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'docs-test-'));
  const png = new PNG({ width: 40, height: 20 });
  png.data.fill(200);
  picture = path.join(dir, 'chart.png');
  await writeFile(picture, PNG.sync.write(png));
});

async function entries(file: string): Promise<Record<string, string>> {
  const zip = await unzipper.Open.buffer(await readFile(file));
  const out: Record<string, string> = {};
  for (const f of zip.files) if (f.type === 'File') out[f.path] = (await f.buffer()).toString('utf8');
  return out;
}

const deck: DocumentModel = {
  kind: 'deck',
  title: 'Community garden plan',
  theme: 'field',
  pages: [
    { layout: 'title', title: 'Community garden plan', blocks: [{ type: 'text', text: 'Invented sample for review' }] },
    { title: 'Why now', blocks: [{ type: 'bullets', items: ['Waitlist of 40 households', 'Council grant closes in March', 'Two volunteers ready to lead'] }], notes: 'Say the grant date first.' },
    { title: 'Budget at a glance', blocks: [{ type: 'stat', value: '$12,400', label: 'Total first year' }, { type: 'stat', value: '18', label: 'Raised beds' }] },
    { title: 'Spend by quarter', blocks: [{ type: 'chart', kind: 'bar', title: 'Spend', categories: ['Q1', 'Q2', 'Q3'], series: [{ name: 'Spend', values: [3000, 4200, 5200] }] }] },
    { title: 'Picks for the first season', blocks: [{ type: 'table', header: ['Crop', 'Beds'], rows: [['Tomatoes', 4], ['Beans', 3]] }] },
    { title: 'Thank you', blocks: [{ type: 'quote', text: 'Plant it and the neighbours come.', by: 'Volunteer lead' }] },
  ],
};

describe('themes', () => {
  it('has six themes that differ in font pairing, surface style and cover', () => {
    const list = Object.values(THEMES);
    expect(list).toHaveLength(6);
    expect(new Set(list.map((t) => `${t.fonts.heading}/${t.fonts.body}/${t.surface}/${t.cover}`)).size).toBe(6);
  });

  it('every theme text pair reaches 4.5 to 1', () => {
    for (const theme of Object.values(THEMES)) {
      const c = theme.colors;
      expect(contrastRatio(c.ink, c.page)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.muted, c.page)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.ink, c.surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('uses only fonts on the safe list', async () => {
    const { SAFE_FONTS } = await import('../themes');
    for (const theme of Object.values(THEMES)) for (const f of [theme.fonts.heading, theme.fonts.body, theme.fonts.mono]) expect(SAFE_FONTS).toContain(f);
  });
});

describe('layout', () => {
  it('chooses layouts from content', () => {
    expect(chooseLayout({ blocks: [{ type: 'chart', kind: 'bar', categories: ['a'], series: [{ name: 's', values: [1] }] }] }, 3)).toBe('chart');
    expect(chooseLayout({ blocks: [{ type: 'text', text: 'hi' }] }, 0)).toBe('title');
    expect(chooseLayout({ blocks: [{ type: 'stat', value: '1', label: 'x' }] }, 2)).toBe('stat');
  });

  it('keeps the sample deck inside the page without overlaps', () => {
    for (const [i, page] of (deck.pages ?? []).entries()) {
      const { boxes } = pageBoxes(page, i, THEMES.field);
      expect(boxProblems(boxes)).toEqual([]);
    }
  });

  it('estimates taller text for narrower boxes', () => {
    expect(textHeight('x'.repeat(400), 3, 16)).toBeGreaterThan(textHeight('x'.repeat(400), 12, 16));
  });
});

describe('checks', () => {
  it('passes the sample deck', () => {
    const report = checkDocument(deck);
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('names an overflowing slide and the element', () => {
    const long = 'word '.repeat(900);
    const report = checkDocument({ ...deck, pages: [{ title: 'Long', blocks: [{ type: 'text', text: long }] }] });
    expect(report.ok).toBe(false);
    expect(report.findings.some((f) => f.where === 'page 1' && (f.check === 'overflow' || f.check === 'outside'))).toBe(true);
  });

  it('flags placeholder words', () => {
    const report = checkDocument({ ...deck, pages: [{ title: 'Draft', blocks: [{ type: 'text', text: 'Lorem ipsum dolor' }] }] });
    expect(report.findings.map((f) => f.check)).toContain('placeholder');
  });

  it('flags a formula that will not parse and passes a good one', () => {
    const bad = checkDocument({ kind: 'sheet', title: 'x', theme: 'plain', sheets: [{ name: 'A', columns: [{ header: 'n' }], rows: [[{ formula: 'SUM(A1' }]] }] });
    expect(bad.findings[0]?.check).toBe('formula');
    const good = checkDocument({ kind: 'sheet', title: 'x', theme: 'plain', sheets: [{ name: 'A', columns: [{ header: 'n' }], rows: [[1], [{ formula: 'SUM(A2:A2)' }]] }] });
    expect(good.ok).toBe(true);
  });
});

describe('pictures and names', () => {
  it('reads PNG size from the header', async () => {
    const info = pictureSize(await readFile(picture));
    expect(info).toEqual({ type: 'png', width: 40, height: 20 });
  });

  it('refuses a GIF header', () => {
    expect(pictureSize(Buffer.from('GIF89a\x01\x00\x01\x00', 'binary'))).toBeUndefined();
  });

  it('names columns A to AA', () => {
    expect([columnLetter(1), columnLetter(26), columnLetter(27)]).toEqual(['A', 'Z', 'AA']);
  });

  it('keeps only a safe file name', () => {
    expect(safeName('../../etc/Plan 2026.pptx')).toBe('Plan 2026');
  });

  it('never picks a name that exists', async () => {
    const folder = await mkdtemp(path.join(dir, 'names-'));
    await writeFile(path.join(folder, 'Plan.pptx'), 'x');
    expect(path.basename(await freshPath(folder, 'Plan', 'pptx'))).toBe('Plan (2).pptx');
  });
});

describe('writing files', () => {
  it('writes a deck with native slides, a chart, a table, notes and a picture', async () => {
    const withPicture: DocumentModel = { ...deck, pages: [...deck.pages!, { title: 'Picture', blocks: [{ type: 'image', path: picture, alt: 'Grey test square' }] }] };
    const folder = await mkdtemp(path.join(dir, 'deck-'));
    // Speaker notes and a native chart are the slide writer's: this test pins that writer. Codesign decks are in codesignSlides.test.ts.
    const result = await createDocument(withPicture, folder, 'Garden plan', 'slides');
    expect(result.ok).toBe(true);
    const parts = await entries(result.path!);
    const slides = Object.keys(parts).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
    expect(slides).toHaveLength(7);
    expect(Object.keys(parts).some((p) => p.startsWith('ppt/charts/chart'))).toBe(true);
    expect(Object.keys(parts).some((p) => p.startsWith('ppt/notesSlides/'))).toBe(true);
    expect(parts['ppt/slides/slide5.xml'] ?? Object.values(parts).join('')).toContain('<a:tbl>');
    expect(Object.keys(parts).some((p) => p.startsWith('ppt/media/'))).toBe(true);
  });

  it('writes a report with heading styles, a table and a footer page number', async () => {
    const report: DocumentModel = {
      kind: 'report',
      title: 'Quarterly notes',
      theme: 'editorial',
      pages: [
        { title: 'Summary', blocks: [{ type: 'text', text: 'Invented figures for a sample.' }] },
        { title: 'Costs', blocks: [{ type: 'table', header: ['Item', 'Cost'], rows: [['Venue', '1200']] }] },
        { title: 'Next steps', blocks: [{ type: 'bullets', items: ['Book venue', 'Confirm speakers'] }] },
      ],
    };
    const folder = await mkdtemp(path.join(dir, 'report-'));
    const result = await createDocument(report, folder, 'Notes');
    expect(result.ok).toBe(true);
    const parts = await entries(result.path!);
    const doc = parts['word/document.xml'];
    expect(doc).toContain('<w:tbl>');
    expect(doc).toContain('Heading1');
    expect(parts['word/footer1.xml'] ?? Object.values(parts).join('')).toContain('PAGE');
    // A three-page report has no contents list: that starts at four pages.
    expect(doc).not.toContain('>Contents<');
  });

  it('writes a budget sheet with formulas, a frozen header and a print area', async () => {
    const sheet: DocumentModel = {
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
        },
      ],
    };
    const folder = await mkdtemp(path.join(dir, 'sheet-'));
    const result = await createDocument(sheet, folder, 'Budget');
    expect(result.ok).toBe(true);
    const parts = await entries(result.path!);
    const xml = parts['xl/worksheets/sheet1.xml'];
    expect(xml).toContain('<f>SUM(B2:B3)</f>');
    expect(xml).toContain('state="frozen"');
    expect(parts['xl/workbook.xml']).toContain('fullCalcOnLoad');
  });

  it('does not write a failed document', async () => {
    const folder = await mkdtemp(path.join(dir, 'bad-'));
    const result = await createDocument({ ...deck, pages: [{ title: 'Pad', blocks: [{ type: 'text', text: 'TODO' }] }] }, folder, 'Bad');
    expect(result.ok).toBe(false);
    expect(result.path).toBeUndefined();
  });

  it('changes one page and leaves the others from the saved model', async () => {
    const folder = await mkdtemp(path.join(dir, 'change-'));
    const first = await createDocument(deck, folder, 'Plan');
    const changed = await changePage(first.path!, 2, { title: 'Why now (revised)', blocks: [{ type: 'text', text: 'Waitlist is now 52 households.' }] });
    expect(changed.ok).toBe(true);
    const model = JSON.parse(await readFile(sidecarPath(changed.path!, 'model'), 'utf8')) as DocumentModel;
    expect(model.pages?.[1]?.title).toBe('Why now (revised)');
    expect(model.pages?.[3]?.title).toBe('Spend by quarter');
    // A change is made in place: the file keeps its name and folder, so there is one file to send.
    expect(changed.path).toBe(first.path);
  });

  it('draws bullet marks in the theme ink, not the default black (poster fault)', async () => {
    const poster: DocumentModel = {
      kind: 'poster',
      title: 'Open day',
      theme: 'night',
      poster: { size: 'A4' },
      pages: [{ title: 'Open day', blocks: [{ type: 'bullets', items: ['Free tours', 'Seed swap'] }] }],
    };
    const folder = await mkdtemp(path.join(dir, 'bullet-'));
    // The bullet marks are the slide writer's; a flyer drawn with Codesign layouts is in codesignSlides.test.ts.
    const result = await createDocument(poster, folder, 'Poster', 'slides');
    expect(result.ok).toBe(true);
    const xml = (await entries(result.path!))['ppt/slides/slide1.xml'] ?? '';
    // Each item is a native bullet: its mark names the theme ink itself, and a wrapped line starts under the words.
    const items = xml.match(/<a:p>[\s\S]*?<\/a:p>/g)!.filter((p) => /Free tours|Seed swap/.test(p));
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item).toMatch(/<a:buClr><a:srgbClr val="E6EDF3"\/><\/a:buClr><a:buSzPct[^>]*\/><a:buChar/);
      const [, left, hang] = /<a:pPr[^>]*marL="(\d+)" indent="-(\d+)"/.exec(item)!;
      expect(Number(left)).toBeGreaterThan(0);
      expect(hang).toBe(left);
    }
  });

  it('draws a report chart as a themed picture with a caption, not as a second table', async () => {
    const report: DocumentModel = {
      kind: 'report',
      title: 'Spend',
      theme: 'field',
      pages: [{ title: 'Spend', blocks: [{ type: 'chart', kind: 'bar', title: 'Spend by quarter', categories: ['Q1', 'Q2'], series: [{ name: 'Spend', values: [3000, 4200] }] }] }],
    };
    const folder = await mkdtemp(path.join(dir, 'chart-report-'));
    const result = await createDocument(report, folder, 'Spend');
    expect(result.ok).toBe(true);
    const parts = await entries(result.path!);
    const doc = parts['word/document.xml'] ?? '';
    expect(doc).toContain('<w:drawing>');
    expect(doc).toContain('Figure: Spend by quarter');
    expect(doc).not.toContain('<w:tbl>');
    expect(Object.keys(parts).some((p) => p.startsWith('word/media/'))).toBe(true);
  });
});
