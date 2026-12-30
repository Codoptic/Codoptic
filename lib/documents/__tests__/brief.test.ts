import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { createDocument } from '../index';
import type { DocumentModel } from '../model';

const brief: DocumentModel = { kind: 'report', form: 'brief', title: 'Garden brief', theme: 'editorial', pages: [{ title: 'The case in one page', blocks: [
  { type: 'text', text: 'A shared garden pays for itself in its second year.' },
  { type: 'bullets', items: ['Forty households are waiting', 'The grant closes in March', 'Two volunteers will lead'] },
  { type: 'stat', value: '$12,400', label: 'Total first year' },
  { type: 'table', header: ['Crop', 'Beds'], rows: [['Tomatoes', 4], ['Beans', 3]] },
  { type: 'text', text: 'Invented figures for this brief.' },
] }] };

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
    const tables = xml.split('<w:tbl>').slice(1);
    expect(tables.length).toBeGreaterThanOrEqual(2);
    const layout = tables[0] ?? '';
    expect(layout.match(/<w:tc>/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(layout).toContain('Forty households are waiting');
    expect(layout).toContain('$12,400');
  }, 120_000);

  it('fills the page: the columns have a minimum height and the notes sit in a band at the foot', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'brief-'));
    const withNotes = { ...brief, pages: [{ ...brief.pages![0]!, notes: 'Invented note for the foot band.' }] };
    const r = await createDocument(withNotes, dir, 'brief-notes');
    expect(r.ok).toBe(true);
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    expect(xml).toContain('Invented note for the foot band.');
    expect(xml).toMatch(/<w:trHeight [^>]*w:hRule="atLeast"/);
    expect(xml).toMatch(/<w:gridSpan w:val="2"\/>/);
  }, 120_000);
});
