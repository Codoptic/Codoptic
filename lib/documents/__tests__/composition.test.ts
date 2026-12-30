import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import ExcelJS from 'exceljs';
import { pageBoxes, posterBoxes, SLIDE_H, type Box } from '../layout';
import { checkDocument } from '../check';
import { createDocument } from '../index';
import { THEMES } from '../themes';
import type { DocumentModel, Page } from '../model';

const theme = THEMES.plain;
const bottom = SLIDE_H - theme.margin;
const titleOf = (boxes: Box[]) => boxes.find((b) => b.role === 'title')!;
const bodyOf = (boxes: Box[]) => boxes.filter((b) => b.block !== undefined && b.role !== 'panel' && b.role !== 'step');

const sparse: Page = { title: 'Why now', blocks: [{ type: 'bullets', items: ['Waitlist of 40', 'Grant closes in March'] }] };
const dense: Page = { title: 'Why now', blocks: [{ type: 'bullets', items: ['Waitlist of 40 households', 'Council grant closes in March', 'Two volunteers ready to lead', 'Shared tools already in the shed', 'Water tank is donated', 'Site visit on Thursday'] }] };

describe('composition: title and body', () => {
  it('leaves a gap under the title at least one title line high', () => {
    for (const page of [sparse, dense]) {
      const { boxes } = pageBoxes(page, 1, theme);
      const t = titleOf(boxes);
      const firstBody = Math.min(...bodyOf(boxes).map((b) => b.y));
      const titleLine = (t.size * 1.2) / 72;
      expect(firstBody - (t.y + t.h)).toBeGreaterThanOrEqual(titleLine);
    }
  });

  it('puts the title at the same height on every content slide', () => {
    const layouts: Page[] = [
      sparse,
      { title: 'Costs', blocks: [{ type: 'table', header: ['A', 'B'], rows: [['x', '1']] }] },
      { title: 'Spend', blocks: [{ type: 'chart', kind: 'bar', categories: ['Q1'], series: [{ name: 's', values: [1] }] }] },
      { title: 'Picks', blocks: [{ type: 'text', text: 'a' }, { type: 'bullets', items: ['b'] }] },
      { title: 'Three', blocks: [{ type: 'stat', value: '1', label: 'a' }, { type: 'stat', value: '2', label: 'b' }, { type: 'stat', value: '3', label: 'c' }] },
    ];
    const ys = layouts.map((p, i) => titleOf(pageBoxes(p, i + 1, theme).boxes).y);
    expect(new Set(ys).size).toBe(1);
  });

  it('fills at least 60% of the height under the title with a sparse page, by growing the words', () => {
    const { boxes } = pageBoxes(sparse, 1, theme);
    const body = bodyOf(boxes);
    const top = Math.min(...body.map((b) => b.y));
    const end = Math.max(...body.map((b) => b.y + b.h));
    expect((end - top) / (bottom - top)).toBeGreaterThanOrEqual(0.6);
  });

  it('keeps a cover subtitle at heading size or larger', () => {
    const cover: Page = { layout: 'title', title: 'Community garden plan', blocks: [{ type: 'text', text: 'Invented sample' }] };
    for (const key of ['plain', 'ember', 'night'] as const) {
      const boxes = pageBoxes(cover, 0, THEMES[key]).boxes;
      const sub = boxes.find((b) => b.text === 'Invented sample')!;
      expect(sub.size).toBeGreaterThanOrEqual(THEMES[key].scale.heading);
    }
  });

  it('shows a figure at 60 pt or more', () => {
    const figures: Page = { title: 'Year', blocks: [{ type: 'stat', value: '12', label: 'Raised beds' }, { type: 'stat', value: '6', label: 'Shifts' }, { type: 'stat', value: '$12,400', label: 'Total' }] };
    const stats = pageBoxes(figures, 1, theme).boxes.filter((b) => b.role === 'stat');
    expect(stats.length).toBe(3);
    for (const s of stats) expect(s.size).toBeGreaterThanOrEqual(60);
  });

  it('gives each slide a footer with its page number, and a source line when it has one', () => {
    const { boxes } = pageBoxes({ ...sparse, source: 'Invented figures' }, 2, theme);
    const footers = boxes.filter((b) => b.role === 'footer');
    expect(footers.map((f) => f.text)).toEqual(expect.arrayContaining(['3', 'Invented figures']));
    for (const f of footers) expect(f.y + f.h).toBeLessThanOrEqual(SLIDE_H);
  });
});

describe('composition: tables fill their space', () => {
  it('gives a short deck table rows of at least 0.6 in and text at the box size', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'table-fill-'));
    const page: Page = { title: 'Plan', blocks: [{ type: 'table', header: ['Crop', 'Beds'], rows: [['Tomatoes', 4], ['Beans', 3], ['Kale', 2], ['Herbs', 3]] }] };
    // The slide writer's own geometry is tested here; decks drawn with Codesign layouts are tested in codesignSlides.test.ts.
    const r = await createDocument({ kind: 'deck', title: 'Plan', theme: 'plain', pages: [page] }, dir, 'table-fill', 'slides');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'ppt/slides/slide1.xml')!.buffer()).toString('utf8');
    const heights = [...xml.matchAll(/<a:tr h="(\d+)"/g)].map((m) => Number(m[1]) / 914400);
    expect(heights.length).toBe(5);
    for (const h of heights) expect(h).toBeGreaterThanOrEqual(0.6);
    expect(xml).toMatch(/<a:rPr[^>]*sz="1800"/);
  });
});

describe('composition: points and timelines', () => {
  it('gives each point its own words and number, not the whole list', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'points-'));
    const doc: DocumentModel = { kind: 'deck', title: 'Four asks', theme: 'plain', pages: [{ title: 'Four asks', blocks: [{ type: 'bullets', items: ['Ask one', 'Ask two', 'Ask three'] }] }] };
    const r = await createDocument(doc, dir, 'points', 'slides');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'ppt/slides/slide1.xml')!.buffer()).toString('utf8');
    // Each point is drawn once: its own text appears, and the list's other items are not repeated in its box.
    expect(xml.match(/Ask one/g)?.length ?? 0).toBe(1);
    expect(xml).toContain('>01<');
  });

  it('draws timeline items as their own text, not as the parent list', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'timeline-'));
    const page: Page = { title: 'Plan', layout: 'timeline', blocks: [{ type: 'bullets', items: ['Survey', 'Build', 'Open'] }] };
    const r = await createDocument({ kind: 'deck', title: 'Plan', theme: 'plain', pages: [page] }, dir, 'timeline', 'slides');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'ppt/slides/slide1.xml')!.buffer()).toString('utf8');
    expect(xml.match(/Build/g)?.length ?? 0).toBe(1);
  });
});

describe('composition: posters', () => {
  it('gives the title about a third of the poster height', () => {
    const poster: Page = { title: 'Come and dig in', blocks: [{ type: 'bullets', items: ['Free tours'] }] };
    const { h, boxes } = posterBoxes(poster, THEMES.ember, { size: 'A3', orientation: 'portrait' });
    const t = boxes.find((b) => b.role === 'title')!;
    expect(t.h).toBeGreaterThanOrEqual(h * 0.25);
  });
});

describe('composition: charts and tables', () => {
  it('draws a one-series chart in one colour, with no varied colours and light gridlines', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'chart-colour-'));
    const doc: DocumentModel = { kind: 'deck', title: 'Spend', theme: 'plain', pages: [{ title: 'Spend rises', blocks: [{ type: 'chart', kind: 'bar', categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Spend', values: [3000, 4200, 3600, 1600] }] }] }] };
    const r = await createDocument(doc, dir, 'chart', 'slides');
    expect(r.ok).toBe(true);
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const chart = await zip.files.find((f) => f.path === 'ppt/charts/chart1.xml')!.buffer();
    const xml = chart.toString('utf8');
    // One series, one colour: no per-point colours (c:dPt) for the bars.
    expect(xml.match(/<c:dPt>/g)?.length ?? 0).toBe(0);
    expect(xml).not.toContain('<c:majorGridlines>');
    expect(xml).toContain('<c:showVal val="1"/>');
  });

  it('right-aligns the header of a figure column in a Word table', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'table-head-'));
    const doc: DocumentModel = { kind: 'report', title: 'Costs', theme: 'plain', pages: [{ title: 'Costs', blocks: [{ type: 'table', header: ['Item', 'Amount'], rows: [['Venue', '1,200'], ['Food', '450']] }] }] };
    const r = await createDocument(doc, dir, 'costs');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    const amountCell = xml.slice(xml.indexOf('>Amount<') - 400, xml.indexOf('>Amount<'));
    expect(amountCell).toContain('w:jc w:val="right"');
  });
});

describe('composition: titles and pages', () => {
  it('reports a title that says rise when the last value falls, without blocking the file', () => {
    const doc: DocumentModel = { kind: 'deck', title: 'Spend', theme: 'plain', pages: [{ title: 'Spend rises through the year', blocks: [{ type: 'chart', kind: 'bar', categories: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: 'Spend', values: [3000, 4200, 3600, 1600] }] }] }] };
    const report = checkDocument(doc);
    const claim = report.findings.find((f) => f.check === 'title-claim');
    expect(claim).toBeDefined();
    expect(report.ok).toBe(true);
  });

  it('reports a page whose title repeats the document title', () => {
    const doc: DocumentModel = { kind: 'report', title: 'Garden brief', theme: 'plain', pages: [{ title: 'Garden brief', blocks: [{ type: 'text', text: 'One page.' }] }] };
    expect(checkDocument(doc).findings.map((f) => f.check)).toContain('repeated-title');
  });

  it('starts a Word section on a new page only when the page asks for it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'newpage-'));
    const doc: DocumentModel = { kind: 'report', title: 'Notes', theme: 'plain', pages: [{ title: 'Summary', blocks: [{ type: 'text', text: 'a' }] }, { title: 'Site', blocks: [{ type: 'bullets', items: ['x', 'y', 'z'] }] }] };
    // Only a page that asks for a new page gets one.
    const asked: DocumentModel = { ...doc, pages: [doc.pages![0]!, { ...doc.pages![1]!, newPage: true }] };
    const rAsked = await createDocument(asked, dir, 'notes-asked');
    const zipAsked = await unzipper.Open.buffer(await readFile(rAsked.path!));
    expect((await zipAsked.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8')).toContain('pageBreakBefore');
    const r = await createDocument(doc, dir, 'notes');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    expect(xml).not.toContain('pageBreakBefore');
  });
});

describe('composition: sheets', () => {
  it('marks the total row bold with a line above and the inputs in a fill', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sheet-look-'));
    const doc: DocumentModel = { kind: 'sheet', title: 'Budget', theme: 'plain', sheets: [{ name: 'Budget', columns: [{ header: 'Item' }, { header: 'Cost', format: 'currency' }], rows: [['Venue', 1200], ['Food', 450], ['Total', { formula: 'SUM(B2:B3)' }]], freezeHeader: true }] };
    const r = await createDocument(doc, dir, 'budget');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.path!);
    const ws = wb.getWorksheet('Budget')!;
    expect(ws.getRow(4).font?.bold).toBe(true);
    // A line item with a formula in its cost is not a total: only the row named Total is bold.
    expect(ws.getRow(2).font?.bold).toBeFalsy();
    expect(ws.getRow(4).getCell(1).border?.top?.style).toBeDefined();
    expect(ws.getRow(2).getCell(2).fill).toBeDefined();
  });
});

describe('composition: the exact poster from the samples', () => {
  it('wraps the headline to the lines it will take, and keeps it inside the page', () => {
    const poster: Page = { title: 'Come and dig in', blocks: [{ type: 'image', path: 'x.png', alt: 'Made-up bars', width: 8 }, { type: 'bullets', items: ['Free tours of the beds', 'Seed swap at 10 am', 'Sign up for a bed'] }] };
    const { h, boxes } = posterBoxes(poster, THEMES.ember, { size: 'A3', orientation: 'portrait', date: 'Saturday 14 March, 9 am to 1 pm', place: 'Shed 2' });
    const t = boxes.find((b) => b.role === 'title')!;
    // The headline's width is the page less the margins; a bold serif glyph averages about 0.6 em.
    const width = h > 0 ? 11.69 - 1.6 : 0;
    const perLine = Math.floor((width * 72) / (t.size * 0.6));
    const words = t.text.split(' ');
    let lines = 1;
    let cur = 0;
    for (const w of words) {
      if (cur === 0) cur = w.length;
      else if (cur + 1 + w.length <= perLine) cur += 1 + w.length;
      else {
        lines++;
        cur = w.length;
      }
    }
    const needed = (lines * t.size * 1.2) / 72;
    expect(t.h).toBeGreaterThanOrEqual(needed - 0.05);
    expect(t.y + t.h).toBeLessThanOrEqual(h / 3 + 0.8);
  });
});

describe('composition: Word keeps a heading and a figure with what follows', () => {
  it('keeps a heading on the page with its first line, and a figure with its caption', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'keep-'));
    const doc: DocumentModel = { kind: 'report', title: 'Keep', theme: 'plain', pages: [
      { title: 'Costs', blocks: [{ type: 'text', text: 'Some words before the chart.' }, { type: 'chart', kind: 'bar', title: 'Spend', categories: ['Q1', 'Q2'], series: [{ name: 'Spend', values: [3, 4] }] }] },
    ] };
    const r = await createDocument(doc, dir, 'keep');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    const styles = (await zip.files.find((f) => f.path === 'word/styles.xml')!.buffer()).toString('utf8');
    // Heading 1 carries keepNext in its style, so every section heading stays with its first line.
    const heading1 = styles.slice(styles.indexOf('w:styleId="Heading1"'), styles.indexOf('w:styleId="Heading1"') + 900);
    expect(heading1).toContain('keepNext');
    // The chart's picture paragraph keeps with the caption that follows it.
    const picture = xml.indexOf('<w:drawing');
    const picturePara = xml.slice(xml.lastIndexOf('<w:p>', picture), picture);
    expect(picturePara).toContain('keepNext');
  });
});

describe('composition: one body size across a deck', () => {
  it('keeps bullet and point text at one size on every content slide', () => {
    const two: Page = { title: 'Asks', blocks: [{ type: 'bullets', items: ['Confirm the grant', 'Lend the plot'] }] };
    const four: Page = { title: 'Why now', blocks: [{ type: 'bullets', items: ['Forty households are waiting', 'The grant closes in March', 'Two volunteers have offered', 'Tools are already donated'] }] };
    const sizes = [two, four].flatMap((p, i) => pageBoxes(p, i + 1, THEMES.editorial).boxes.filter((b) => b.role === 'bullets' || b.role === 'point').map((b) => b.size));
    expect(sizes.length).toBeGreaterThan(0);
    expect(new Set(sizes).size).toBe(1);
  });
});

describe('composition: a sheet with a title', () => {
  it('puts the title in row 1, the header in row 2, and shifts formula references by one row', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'sheet-title-'));
    const doc: DocumentModel = { kind: 'sheet', title: 'Budget', theme: 'plain', sheets: [{ name: 'Budget', title: 'First-year budget (invented)', columns: [{ header: 'Item' }, { header: 'Cost', format: 'currency' }], rows: [['Venue', 1200], ['Food', 450], ['Total', { formula: 'SUM(B2:B3)' }]] }] };
    const r = await createDocument(doc, dir, 'budget-title');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(r.path!);
    const ws = wb.getWorksheet('Budget')!;
    expect(ws.getCell('A1').value).toBe('First-year budget (invented)');
    expect(ws.getCell('A2').value).toBe('Item');
    expect(ws.getCell('B5').value).toEqual({ formula: 'SUM(B3:B4)', result: undefined });
    expect(ws.getCell('A5').font?.bold).toBe(true);
  });
});

describe('composition: long statements and points fit their boxes', () => {
  it('sizes a long statement and four long points to fit, without an overflow finding', () => {
    const statement: Page = { layout: 'statement', blocks: [{ type: 'text', text: 'It costs more in the first year and returns more from the second, once the beds, the tank and the swap are paying their way.' }] };
    const points: Page = { title: 'Why the case is strong now', blocks: [{ type: 'bullets', items: ['Forty households are on the waiting list for a bed', 'The council grant closes in March and needs a yes first', 'Two volunteers have offered to lead the first season', 'Tools and a shed are already donated by a neighbour'] }] };
    const doc: DocumentModel = { kind: 'deck', title: 'Long', theme: 'editorial', pages: [{ title: 'Cover', layout: 'title', blocks: [{ type: 'text', text: 'Sub' }] }, statement, points] };
    const report = checkDocument(doc);
    expect(report.findings.filter((f) => f.check === 'overflow')).toEqual([]);
  });
});
