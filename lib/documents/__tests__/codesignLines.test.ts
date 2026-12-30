import { describe, expect, it } from 'vitest';
import unzipper from 'unzipper';
import { codesignSlides } from '../codesignSlides';
import type { DocumentModel } from '../model';

/** Invented page: two facts and a name, each its own line in the source. */
const lines: DocumentModel = { kind: 'deck', title: 'Site facts (invented)', theme: 'plain', pages: [
  { title: 'Site facts (invented)', blocks: [{ type: 'text', text: 'Invented cover' }] },
  { title: 'Site facts', blocks: [{ type: 'text', text: 'Beds: 7200' }, { type: 'text', text: 'Tank: 2400' }, { type: 'text', text: 'Fence Gate' }] },
] };

/** Invented deck: a table of dollar amounts, then a bar chart of the same money. */
const money: DocumentModel = { kind: 'deck', title: 'Costs (invented)', theme: 'plain', pages: [
  { title: 'Costs (invented)', blocks: [{ type: 'text', text: 'Invented cover' }] },
  { title: 'Costs', blocks: [{ type: 'table', header: ['Item', 'Cost'], rows: [['Raised beds', '$7,200'], ['Water tank', '$2,400']] }] },
  { title: 'Cost by item', blocks: [{ type: 'chart', kind: 'bar', categories: ['Beds', 'Tank', 'Fence'], series: [{ name: 'Cost', values: [7200, 2400, 1800] }] }] },
] };

async function parts(file: Buffer, re: RegExp): Promise<string> {
  const zip = await unzipper.Open.buffer(file);
  return (await Promise.all(zip.files.filter((f) => re.test(f.path)).map(async (f) => (await f.buffer()).toString('utf8')))).join('\n');
}

describe('lines of a page stay on their own lines', () => {
  it('does not run two facts together on one line, and keeps each name whole', async () => {
    const r = await codesignSlides(lines, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const xml = await parts(r.bytes, /^ppt\/slides\/slide\d+\.xml$/);
    expect(xml).not.toContain('Beds: 7200 Tank');
    expect(xml).not.toContain('Tank: 2400 Fence');
    for (const line of ['Beds: 7200', 'Tank: 2400', 'Fence Gate']) expect(xml, line).toContain(line);
  }, 240_000);
});

describe('amounts of money keep their currency sign', () => {
  it('writes a chart of money with a dollar format, as the table beside it does', async () => {
    const r = await codesignSlides(money, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const charts = await parts(r.bytes, /^ppt\/charts\/chart\d+\.xml$/);
    expect(charts).toMatch(/numFmt formatCode="[^"]*\$/);
  }, 240_000);
});
