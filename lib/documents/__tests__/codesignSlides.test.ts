import { keepFontsDrawable } from '../codesignSlides';
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import unzipper from 'unzipper';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { codesignSlides } from '../codesignSlides';
import { createDocument } from '../index';
import type { DocumentModel } from '../model';
import { findSoffice } from '../render';

/** Invented deck: a cover, a table, a chart with a takeaway, a figure, a list and a quote. */
const deck: DocumentModel = { kind: 'deck', title: 'Garden plan (invented)', theme: 'plain', pages: [
  { title: 'Garden plan (invented)', blocks: [{ type: 'text', text: 'An invented plan for a shared garden' }] },
  { title: 'Costs', blocks: [{ type: 'table', header: ['Item', 'Cost'], rows: [['Raised beds', '$7,200'], ['Water tank', '$2,400']] }] },
  { title: 'Cost by item', blocks: [{ type: 'chart', kind: 'bar', categories: ['Beds', 'Tank'], series: [{ name: 'Cost', values: [7200, 2400] }] }, { type: 'text', text: 'Beds cost most.' }] },
  { title: 'First year', blocks: [{ type: 'stat', value: '$12,400', label: 'Total first year' }, { type: 'text', text: 'Invented figure for the plan.' }] },
  { title: 'Next steps', blocks: [{ type: 'bullets', items: ['Confirm the site', 'Order the tank'] }] },
  { title: 'Words', blocks: [{ type: 'quote', text: 'Invented words of praise.', by: 'Invented Person' }] },
] };

const flyer: DocumentModel = { kind: 'poster', title: 'Open day (invented)', theme: 'plain', pages: [
  { title: 'Open day (invented)', blocks: [{ type: 'text', text: 'Free entry at the invented community hall, Saturday 14 February.' }, { type: 'bullets', items: ['Tours at 10', 'Seedlings at noon'] }] },
] };

async function slideXml(file: Buffer): Promise<string> {
  const zip = await unzipper.Open.buffer(file);
  const slides = zip.files.filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.path));
  const parts = await Promise.all(slides.map((f) => f.buffer()));
  return parts.map((b) => b.toString('utf8')).join('\n');
}

describe('a deck and a flyer drawn with Codesign layouts', () => {
  it('draws each page with a layout and exports an editable PowerPoint file', async () => {
    const r = await codesignSlides(deck, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const xml = await slideXml(r.bytes);
    // The words are text in the slides, not pictures: they can be edited in PowerPoint.
    expect(xml).toContain('Raised beds');
    expect(xml).toContain('$12,400');
    expect(xml).toContain('Confirm the site');
    expect(xml).toContain('Invented words of praise.');
  }, 240_000);

  it('draws a flyer as one poster board with its words as text', async () => {
    const r = await codesignSlides(flyer, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const xml = await slideXml(r.bytes);
    expect(xml).toContain('Tours at 10');
  }, 240_000);

  it('is the file make_document writes for a deck when Codesign can draw it', async () => {
    if (!(await findSoffice())) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'deck-codesign-'));
    const made = await createDocument(deck, dir, 'deck');
    expect(made.ok).toBe(true);
    const xml = await slideXml(await readFile(made.path!));
    expect(xml).toContain('Raised beds');
  }, 240_000);
});

describe('font stacks that draw', () => {
  it('puts Georgia before Iowan Old Style, whose titling face on this Mac has no lowercase letters', () => {
    const tokens = [{ name: 'font-display', kind: 'font', value: '"Iowan Old Style", Palatino, serif' }, { name: 'font-body', kind: 'font', value: 'Inter, Arial, sans-serif' }] as never[];
    const out = keepFontsDrawable(tokens) as { name: string; value: string }[];
    expect(out[0]?.value.startsWith('Georgia')).toBe(true);
    expect(out[1]?.value).toBe('Inter, Arial, sans-serif');
  });
});

describe('every font a Codesign theme can put into a file', () => {
  const SAFE = ['Georgia', 'Arial', 'Verdana', 'Trebuchet MS', 'Tahoma', 'Courier New', 'Arial Black'];
  const themeStacks = [
    '"Iowan Old Style", Palatino, "Palatino Linotype", Georgia, serif',
    'Didot, "Bodoni 72", "Times New Roman", serif',
    'Charter, "Bitstream Charter", Georgia, serif',
    '"Source Serif 4", Charter, Georgia, "Times New Roman", serif',
    '"Helvetica Neue", Helvetica, Arial, sans-serif',
    'Futura, "Century Gothic", "Trebuchet MS", Arial, sans-serif',
    '"Gill Sans", "Gill Sans MT", Calibri, Arial, sans-serif',
    '"Avenir Next", Avenir, "Helvetica Neue", Helvetica, Arial, sans-serif',
    '"JetBrains Mono", Menlo, Monaco, Consolas, "Courier New", monospace',
  ];
  it('puts a face that ships with Windows and Mac first in every stack', () => {
    const tokens = themeStacks.map((value, i) => ({ name: `font-${i}`, kind: 'font', value })) as never[];
    for (const t of keepFontsDrawable(tokens) as { value: string }[]) {
      const first = t.value.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
      expect(SAFE).toContain(first);
    }
  });
});
