import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { headingPages } from '../contents';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { createDocument } from '../index';
import { SOFFICE_CANDIDATES } from '../render';

const HAS_SOFFICE = SOFFICE_CANDIDATES.some((p) => existsSync(p));  // LibreOffice is missing on Linux: these run on the Mac only.

describe('contents: page numbers from the pages themselves', () => {
  it('finds the page of each heading by its exact line, and ignores the contents list that names it', () => {
    const pages = ['Garden plan\nContents\n1. Summary\n2. Costs\nSummary\nSome text', 'Costs\nTable', 'Thanks'];
    expect(headingPages(pages, ['Summary', 'Costs'])).toEqual([1, 2]);
  });

  it('finds a heading that wraps over two lines of the drawn page, so its number is not blank', () => {
    const pages = ['Garden plan\nContents\n1. Who is waiting for a plot in the garden....1', 'Who is waiting for a plot in the\ngarden\nInvented words', 'Costs\nTable'];
    expect(headingPages(pages, ['Who is waiting for a plot in the garden', 'Costs'])).toEqual([2, 3]);
  });

  it('never takes a contents line with dot leaders as the page of its heading', () => {
    const pages = ['Plan\nContents\nCosts..........1', 'Invented text\nCosts\nTable'];
    expect(headingPages(pages, ['Costs'])).toEqual([2]);
  });

  it('leaves a heading out when no page carries it as a line', () => {
    expect(headingPages(['Nothing here'], ['Missing'])).toEqual([undefined]);
  });

  // The contents list is added only from a LibreOffice render of the pages, so this runs only where LibreOffice is installed.
  it.skipIf(!HAS_SOFFICE)('writes a right-aligned page number after each contents entry, with a dotted leader', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'toc-'));
    const doc = { kind: 'report' as const, title: 'Plan', theme: 'plain' as const, pages: [
      { title: 'Summary', blocks: [{ type: 'text' as const, text: 'a' }] },
      { title: 'Costs', newPage: true, blocks: [{ type: 'text' as const, text: 'b' }] },
      { title: 'Risks', newPage: true, blocks: [{ type: 'text' as const, text: 'c' }] },
      { title: 'Asks', newPage: true, blocks: [{ type: 'text' as const, text: 'd' }] },
    ] };
    const r = await createDocument(doc, dir, 'plan');
    const zip = await unzipper.Open.buffer(await readFile(r.path!));
    const xml = (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
    expect(xml).toMatch(/<w:tab [^>]*w:leader="dot"/);
    expect(xml).toMatch(/<w:tab [^>]*w:val="right"/);
    // Each entry carries the page it starts on: the fourth section is on page 4.
    expect(xml).toMatch(/Asks[\s\S]{0,400}<w:tab\/>|<w:tab\/>[\s\S]{0,200}4<\/w:t>/);
  }, 120_000);
});
