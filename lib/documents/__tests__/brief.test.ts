import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { createDocument } from '../index';
import type { DocumentModel } from '../model';
import { themeFor } from '../themes';

const brief: DocumentModel = { kind: 'report', form: 'brief', title: 'Garden brief', theme: 'editorial', pages: [{ title: 'The case in one page', blocks: [
  { type: 'text', text: 'A shared garden pays for itself in its second year.' },
  { type: 'bullets', items: ['Forty households are waiting', 'The grant closes in March', 'Two volunteers will lead'] },
  { type: 'stat', value: '$12,400', label: 'Total first year' },
  { type: 'table', header: ['Crop', 'Beds'], rows: [['Tomatoes', 4], ['Beans', 3]] },
  { type: 'text', text: 'Invented figures for this brief.' },
] }] };

/** The first top-level table of the document, with the tables nested inside it. */
function outerTable(xml: string): string {
  const start = xml.indexOf('<w:tbl>');
  let depth = 0;
  for (let i = start; i < xml.length;) {
    if (xml.startsWith('<w:tbl>', i)) {
      depth++;
      i += 7;
    } else if (xml.startsWith('</w:tbl>', i)) {
      depth--;
      i += 8;
      if (depth === 0) return xml.slice(start, i);
    } else i++;
  }
  return xml.slice(start);
}

describe('one-page brief', () => {
  it('lays the lead across the top and the detail in two columns, not as a report cut short', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brief-'));
    const r = await createDocument(brief, dir, 'brief');
    expect(r.ok).toBe(true);
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    expect(xml).toContain('A shared garden pays for itself');
    expect(xml).not.toContain('pageBreakBefore');
    // A layout table holds the two columns of detail: the bullets and the figure sit in its cells, and the data table comes after it.
    // The layout table is read whole, counting nested tables, so the facts row (a table of its own) is inside it.
    expect((xml.match(/<w:tbl>/g) ?? []).length).toBeGreaterThanOrEqual(2);
    const layout = outerTable(xml);
    expect(layout.match(/<w:tc>/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(layout).toContain('Forty households are waiting');
    expect(layout).toContain('$12,400');
  }, 120_000);

  it('fills the page when there is no table or chart: the detail rows reach the foot, not two thirds down', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brief-'));
    const words = { ...brief, pages: [{ title: 'The case in one page', blocks: [
      { type: 'text', text: 'A shared garden pays for itself in its second year.' },
      { type: 'stat', value: '$12,400', label: 'Total first year' },
      { type: 'bullets', items: ['Forty households are waiting', 'The grant closes in March'] },
      { type: 'heading', text: 'Why now', level: 2 },
      { type: 'text', text: 'Invented words for the brief.' },
    ] }] };
    const r = await createDocument(words, dir, 'brief-fill');
    expect(r.ok).toBe(true);
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    // The page's usable height in twips: A4 less the top and bottom margins of the theme.
    const usable = (11.69 - 2 * themeFor(brief.theme).margin) * 1440;
    const minimums = [...xml.matchAll(/<w:trHeight[^>]*\/>/g)]
      .map((m) => m[0])
      .filter((tag) => tag.includes('w:hRule="atLeast"'))
      .map((tag) => Number(/w:val="(\d+)"/.exec(tag)![1]));
    // The title and lead are not minimums, so the detail rows must reserve most of the rest; the drawn page is checked in the trials.
    expect(minimums.reduce((sum, h) => sum + h, 0)).toBeGreaterThanOrEqual(usable * 0.6);
  }, 120_000);

  it('sets the contact box at the height its words need, directly under the content, with no fixed minimum', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brief-'));
    const withNotes = { ...brief, pages: [{ ...brief.pages![0]!, notes: 'Invented note for the foot band.' }] };
    const r = await createDocument(withNotes, dir, 'brief-notes');
    expect(r.ok).toBe(true);
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    const at = xml.indexOf('Invented note for the foot band.');
    expect(at).toBeGreaterThan(0);
    // The row that holds the contact has no fixed height: it takes the two lines it needs.
    const rowStart = Math.max(xml.lastIndexOf('<w:tr>', at), xml.lastIndexOf('<w:tr ', at));
    expect(xml.slice(rowStart, at)).not.toMatch(/<w:trHeight/);
    // Nothing on the page reserves a minimum height, so the empty space is not held above the contact box.
    expect(xml).not.toMatch(/w:hRule="atLeast"/);
    expect(xml).toMatch(/<w:gridSpan w:val="2"\/>/);
  }, 120_000);
});
