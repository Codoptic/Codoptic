import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { createDocument } from '../index';
import type { DocumentModel } from '../model';

async function wordXml(doc: DocumentModel, name: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wl-'));
  const r = await createDocument(doc, dir, name);
  expect(r.ok).toBe(true);
  const zip = await unzipper.Open.buffer(await readFile(r.path!));
  return (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
}

const paragraphs = (xml: string) => xml.split('<w:p>').slice(1).map((p) => p.split('</w:p>')[0] ?? '');

describe('word layout: lists, quotes, captions and tables', () => {
  it('keeps the line that introduces a list with the list', async () => {
    const xml = await wordXml({ kind: 'report', title: 'Keep', theme: 'plain', pages: [{ title: 'Two ways', blocks: [
      { type: 'text', text: 'Two ways to start are set out below.' },
      { type: 'bullets', items: ['Plant first', 'Build first'] },
    ] }] }, 'keep-list');
    const intro = paragraphs(xml).find((p) => p.includes('Two ways to start are set out'))!;
    expect(intro).toContain('keepNext');
  });

  it('keeps the items of a list together, so no bullet is left alone at a page foot', async () => {
    const xml = await wordXml({ kind: 'report', title: 'Keep', theme: 'plain', pages: [{ title: 'Items', blocks: [{ type: 'bullets', items: ['One', 'Two', 'Three'] }] }] }, 'keep-items');
    const items = paragraphs(xml).filter((p) => /<w:t[^>]*>(One|Two|Three)</.test(p));
    expect(items.length).toBe(3);
    expect(items[0]).toContain('keepNext');
    expect(items[1]).toContain('keepNext');
    expect(items[2]).not.toContain('keepNext');
  });

  it('gives a quote room above it and keeps its speaker with it', async () => {
    const xml = await wordXml({ kind: 'report', title: 'Quote', theme: 'plain', pages: [{ title: 'Quote', blocks: [
      { type: 'bullets', items: ['A point'] },
      { type: 'quote', text: 'Invented words.', by: 'Invented speaker' },
    ] }] }, 'quote');
    const quote = paragraphs(xml).find((p) => p.includes('Invented words.'))!;
    expect(Number(quote.match(/w:before="(\d+)"/)?.[1] ?? 0)).toBeGreaterThanOrEqual(240);
    expect(quote).toContain('keepNext');
  });

  it('keeps a table with its caption, and no row splits across a page', async () => {
    const xml = await wordXml({ kind: 'report', title: 'Table', theme: 'plain', pages: [{ title: 'Costs', blocks: [
      { type: 'table', caption: 'Sample costs', header: ['Item', 'Amount'], rows: [['Venue', '1,200'], ['Food', '450']] },
    ] }] }, 'table-keep');
    const caption = paragraphs(xml).find((p) => p.includes('Sample costs'))!;
    expect(caption).toContain('keepNext');
    expect((xml.match(/<w:cantSplit\/>/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it('gives table cells side padding, and more on the right of a figure column', async () => {
    const xml = await wordXml({ kind: 'report', title: 'Pad', theme: 'plain', pages: [{ title: 'Pad', blocks: [
      { type: 'table', header: ['Item', 'Amount'], rows: [['Venue', '1,200']] },
    ] }] }, 'pad');
    const margins = [...xml.matchAll(/<w:tcMar>.*?<\/w:tcMar>/g)].map((m) => m[0]);
    expect(margins.length).toBeGreaterThan(0);
    for (const m of margins) expect(Number(m.match(/<w:left w:type="dxa" w:w="(\d+)"/)![1])).toBeGreaterThanOrEqual(120);
    expect(margins.some((m) => Number(m.match(/<w:right w:type="dxa" w:w="(\d+)"/)![1]) >= 160)).toBe(true);
  });

  it('never draws a picture wider than the text block', async () => {
    const { PNG } = await import('pngjs');
    const dir = await mkdtemp(path.join(os.tmpdir(), 'wide-pic-'));
    const png = new PNG({ width: 1200, height: 300 });
    png.data.fill(120);
    const picture = path.join(dir, 'wide.png');
    await writeFile(picture, PNG.sync.write(png));
    const xml = await wordXml({ kind: 'report', title: 'Wide', theme: 'plain', pages: [{ title: 'Wide', blocks: [
      { type: 'image', path: picture, alt: 'Invented wide bars', width: 12 },
    ] }] }, 'wide');
    const cx = Number(xml.match(/<wp:extent cx="(\d+)"/)?.[1] ?? 0);
    const textWidthEmu = (8.27 - 2 * 0.7) * 914400;
    expect(cx).toBeGreaterThan(0);
    expect(cx).toBeLessThanOrEqual(textWidthEmu + 1);
  });
});
