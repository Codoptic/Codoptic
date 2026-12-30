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

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
async function zipNames(file: Buffer): Promise<string[]> {
  const zip = await unzipper.Open.buffer(file);
  return zip.files.map((f) => f.path);
}

describe('speaker notes and pictures on Codesign pages', () => {
  it('keeps each page\'s speaker notes in the file', async () => {
    const doc: DocumentModel = { ...deck, pages: [{ ...deck.pages![1]!, notes: 'Invented speaker note about the table.' }, ...deck.pages!.slice(2)] };
    const r = await codesignSlides(doc, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const notes = await Promise.all((await unzipper.Open.buffer(r.bytes)).files.filter((f) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f.path)).map((f) => f.buffer()));
    expect(notes.map((b) => b.toString('utf8')).join('\n')).toContain('Invented speaker note about the table.');
  }, 240_000);

  it('shows a picture given for a page, even when the page also has a table', async () => {
    const doc: DocumentModel = { kind: 'deck', title: 'Garden plan (invented)', theme: 'plain', pages: [
      { title: 'Costs', blocks: [{ type: 'table', header: ['Item', 'Cost'], rows: [['Raised beds', '$7,200']] }, { type: 'image', path: 'invented-site.png' } as never] },
    ] };
    const pictures = new Map([['invented-site.png', { type: 'png' as const, width: 1, height: 1, data: ONE_PIXEL_PNG }]]);
    const r = await codesignSlides(doc, pictures);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const media = (await zipNames(r.bytes)).filter((n) => n.startsWith('ppt/media/'));
    expect(media.length).toBeGreaterThan(0);
  }, 240_000);
});

/** Every line of words the person gave, from the page titles and blocks. */
function wordsGiven(doc: DocumentModel): string[] {
  return (doc.pages ?? []).flatMap((p) => [p.title ?? '', ...p.blocks.flatMap((b): string[] => {
    if (b.type === 'text' || b.type === 'heading') return [b.text];
    if (b.type === 'bullets') return b.items;
    if (b.type === 'quote') return [b.text, b.by ?? ''];
    if (b.type === 'stat') return [b.value, b.label];
    if (b.type === 'table') return [...b.header, ...b.rows.flat()];
    return [];
  })]).filter(Boolean);
}

describe('no word the person gave is lost', () => {
  it('puts every line of the flyer in the file or in a Left out note', async () => {
    const r = await codesignSlides(flyerFull, new Map());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const xml = await slideXml(r.bytes);
    const reply = r.notes.join(' ');
    // Case is not compared: a label style sets capitals, and the words are still there.
    const lower = (t: string) => t.toLowerCase();
    for (const line of wordsGiven(flyerFull)) expect(lower(xml).includes(lower(line)) || lower(reply).includes(lower(line)), line).toBe(true);
  }, 240_000);
});

const flyerFull: DocumentModel = { kind: 'poster', title: 'Ellery Street garden open day', theme: 'field', pages: [
  { title: 'Open day', blocks: [
    { type: 'text', text: 'Saturday 14 February 2027, 9am to 12pm' },
    { type: 'text', text: 'Come and see the site, meet the volunteers and sign up for a plot.' },
    { type: 'bullets', items: ['Free entry', 'Tea and coffee', 'Plot sign-up on the day'] },
  ] },
] };
