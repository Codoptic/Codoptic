import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMakeDocument, type PageLook, type Drafts } from '../tool';
import { PNG } from 'pngjs';

const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const plan = {
  kind: 'report',
  title: 'Invented notes',
  theme: 'editorial',
  pages: [
    { title: 'One', blocks: [{ type: 'text', text: 'First page of invented notes.' }] },
    { title: 'Two', blocks: [{ type: 'text', text: 'Second page.' }] },
  ],
};

describe('make_document', () => {
  it('creates a file and returns it in files with its mime type', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'create', name: 'Notes', document: plan }, folder, nothingDrawn);
    expect(out.failed).toBeFalsy();
    const file = out.files?.[0];
    expect(out.files).toHaveLength(1);
    expect(file?.name).toBe('Notes.docx');
    expect(file?.mime).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect((await readFile(file?.path ?? '')).length).toBeGreaterThan(1000);
  });

  it('gives a clear reason when the document is wrong', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'create', name: 'Bad', document: { kind: 'report', title: 'x', theme: 'plain', pages: [] } }, folder);
    expect(out.failed).toBe(true);
    expect(out.text).toMatch(/at least one page/);
    expect(out.files).toBeUndefined();
  });

  it('changes one page of an earlier file in place, under its plain name, with no copy left in the folder', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    await runMakeDocument({ action: 'create', name: 'Notes', document: plan }, folder, nothingDrawn);
    const out = await runMakeDocument({ action: 'change', name: 'Notes.docx', page: 2, replacement: { title: 'Two again', blocks: [{ type: 'text', text: 'Changed.' }] } }, folder, nothingDrawn);
    expect(out.failed).toBeFalsy();
    expect(out.files?.[0]?.name).toBe('Notes.docx');
    expect((await readdir(folder)).sort()).toEqual(['Notes.docx']);
  }, 120_000);

  it('leaves only the finished file in the folder after a look-and-fix change', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    await runMakeDocument({ action: 'create', name: 'Notes', document: plan }, folder, nothingDrawn);
    await runMakeDocument({ action: 'change', name: 'Notes.docx', page: 2, replacement: { title: 'Two', blocks: [{ type: 'text', text: 'Again.' }] } }, folder, await fixedLook(os.tmpdir(), [0.08, 0.1, 0.5, 0.12]));
    expect((await readdir(folder)).sort()).toEqual(['Notes.docx']);
  }, 120_000);

  it('reports the page count that was drawn, not the count the model wrote', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const report = { kind: 'report', title: 'Four', theme: 'plain', pages: ['A', 'B', 'C', 'D'].map((t) => ({ title: t, blocks: [{ type: 'text', text: `Invented words on ${t}.` }] })) };
    const oneDrawn: PageLook = async () => {
      const picture = path.join(os.tmpdir(), `one-page-${Date.now()}.png`);
      const png = new PNG({ width: 300, height: 200 });
      png.data.fill(255);
      await writeFile(picture, PNG.sync.write(png));
      return { pictures: [picture] };
    };
    const out = await runMakeDocument({ action: 'create', name: 'Four', document: report }, folder, oneDrawn);
    expect(out.text).toMatch(/with 1 page\b/);
    expect(out.text).not.toMatch(/with 4 pages/);
  }, 120_000);

  it('refuses to change a file that was never made here', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'change', name: '../secret.docx', page: 1, replacement: { blocks: [] } }, folder);
    expect(out.failed).toBe(true);
  });

  it('checks without writing anything', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'check', document: plan }, folder);
    expect(out.failed).toBeFalsy();
    expect(out.text).toMatch(/Nothing was saved/);
    expect(out.files).toBeUndefined();
  });

  it('attaches a picture of page one with the file when one can be drawn', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'create', name: 'Notes', document: plan }, folder, await fixedLook(folder, [0.08, 0.2, 0.84, 0.6]));
    // The chat gets the file alone; the picture is for the model to look at.
    expect(out.files?.map((f) => f.mime)).toEqual([MIME_DOCX]);
    expect(out.pictures?.map((f) => f.mime)).toEqual(['image/png']);
    expect(out.text).toMatch(/Look 1 of 3: no empty lower areas/);
  });

  it('names the page and the fault when a drawn page has an empty lower area, and attaches that page', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const deck = { kind: 'deck', title: 'Invented deck', theme: 'plain', pages: [{ title: 'Why now', blocks: [{ type: 'bullets', items: ['One', 'Two'] }] }] };
    const out = await runMakeDocument({ action: 'create', name: 'Deck', document: deck }, folder, await fixedLook(folder, [0.08, 0.1, 0.5, 0.12]));
    expect(out.text).toMatch(/Look 1 of 3 found: page 1: the lower/);
    expect(out.text).toMatch(/Fix these with a change to each named page/);
    // The file, the first page, and the flagged second page.
    expect(out.files?.map((f) => f.mime)).toEqual(['application/vnd.openxmlformats-officedocument.presentationml.presentation']);
    expect(out.pictures?.map((f) => f.mime)).toEqual(['image/png', 'image/png']);
  });

  it('hands over after three looks at one file and draws no more', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const look = await fixedLook(folder, [0.08, 0.1, 0.5, 0.12]);
    const deck = { kind: 'deck', title: 'Invented deck', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'bullets', items: ['A', 'B'] }] }, { title: 'Two', blocks: [{ type: 'bullets', items: ['C', 'D'] }] }] };
    await runMakeDocument({ action: 'create', name: 'Deck', document: deck }, folder, look);
    const second = await runMakeDocument({ action: 'change', name: 'Deck.pptx', page: 2, replacement: { title: 'Two', blocks: [{ type: 'text', text: 'Again.' }] } }, folder, look);
    expect(second.text).toMatch(/Look 2 of 3/);
    const third = await runMakeDocument({ action: 'change', name: 'Deck.pptx', page: 2, replacement: { title: 'Two', blocks: [{ type: 'text', text: 'Third.' }] } }, folder, look);
    expect(third.text).toMatch(/Look 3 of 3 found.*last look/);
    const fourth = await runMakeDocument({ action: 'change', name: 'Deck.pptx', page: 2, replacement: { title: 'Two', blocks: [{ type: 'text', text: 'Fourth.' }] } }, folder, look);
    expect(fourth.text).toMatch(/already. Hand it over/);
    // Four real slide files are written and measured: about 5 s alone, past 30 s when the Mac runs three test runs at once.
  }, 120_000);
  it('says nothing about the page count when the person named no count', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const report = { kind: 'report', title: 'Four', theme: 'plain', pages: ['A', 'B', 'C', 'D'].map((t) => ({ title: t, blocks: [{ type: 'text', text: `Invented words on ${t}.` }] })) };
    const out = await runMakeDocument({ action: 'create', name: 'Four', document: report }, folder, oneDrawn(folder));
    expect(out.text).not.toMatch(/asked for/);
    expect(out.text).not.toMatch(/exactPages/);
  });

  it('says once that a report came short of the pages the person asked for, and asks for more words in each section', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const report = { kind: 'report', title: 'Four', theme: 'plain', pages: ['A', 'B', 'C', 'D'].map((t) => ({ title: t, blocks: [{ type: 'text', text: `Invented words on ${t}.` }] })) };
    const out = await runMakeDocument({ action: 'create', name: 'Four', document: report }, folder, oneDrawn(folder), undefined, { given: () => ({ all: '', person: 'Make a four-page report.' }) });
    expect(out.text.match(/came to 1 page, and 4 were asked for/g)).toHaveLength(1);
    expect(out.text).toMatch(/write more in each section from what the person gave/);
    expect(out.text).toMatch(/without new facts/);
    expect(out.text).not.toMatch(/Say the real page count/);
  });

  it('asks for more words with "the reader", and only for a Word report', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const pages = ['A', 'B', 'C', 'D'].map((t) => ({ title: t, blocks: [{ type: 'text', text: `Invented words on ${t}.` }] }));
    const given = { given: () => ({ all: '', person: 'Make a four-page report.' }) };
    const report = await runMakeDocument({ action: 'create', name: 'Four', document: { kind: 'report', title: 'Four', theme: 'plain', pages } }, folder, oneDrawn(folder), undefined, given);
    expect(report.text).toMatch(/what the reader is asked to decide/);
    expect(report.text).not.toMatch(/council/);
    const deck = await runMakeDocument({ action: 'create', name: 'Four deck', document: { kind: 'deck', title: 'Four', theme: 'plain', pages } }, folder, oneDrawn(folder), undefined, given);
    expect(deck.text).not.toMatch(/came to/);
  });

  it('on the second try still short, the file stands and the reply says to give the real page count', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const drafts: Drafts = new Map();
    const report = { kind: 'report', title: 'Four', theme: 'plain', pages: ['A', 'B', 'C', 'D'].map((t) => ({ title: t, blocks: [{ type: 'text', text: `Invented words on ${t}.` }] })) };
    const given = { given: () => ({ all: '', person: 'Make a four-page report.' }) };
    await runMakeDocument({ action: 'create', name: 'Four', document: report }, folder, oneDrawn(folder), drafts, given);
    const second = await runMakeDocument({ action: 'create', name: 'Four', document: report }, folder, oneDrawn(folder), drafts, given);
    expect(second.failed).toBeFalsy();
    expect(second.files).toHaveLength(1);
    expect(second.text).toMatch(/Say the real page count, 1, to the person/);
    expect(second.text).not.toMatch(/write more in each section/);
  });

  it('takes a document sent again in the same run as the same file, and never touches one changed since', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const drafts: Drafts = new Map();
    const make = (name: string) => runMakeDocument({ action: 'create', name, document: plan }, folder, nothingDrawn, drafts);
    await make('garden_report');
    const again = await make('Garden report');
    expect(again.files?.[0]?.name).toBe('garden_report.docx');
    expect(again.text).toContain('in place of the draft');
    expect((await readdir(folder)).filter((f) => f.endsWith('.docx'))).toEqual(['garden_report.docx']);
    const file = path.join(folder, 'garden_report.docx');
    const clock = path.join(folder, 'clock');
    execFileSync('cp', ['-p', file, clock]);
    await writeFile(file, 'the person saved their own words');
    // A program that puts the old time back: the words differ all the same.
    execFileSync('touch', ['-r', clock, file]);
    expect((await stat(file)).mtimeMs).toBe((await stat(clock)).mtimeMs);
    const after = await make('garden_report');
    expect(await readFile(file, 'utf8')).toBe('the person saved their own words');
    expect(after.files?.[0]?.name).toBe('garden_report (2).docx');
    // Another run knows nothing of these drafts, so it never replaces them.
    const other = await runMakeDocument({ action: 'create', name: 'garden_report', document: plan }, folder, nothingDrawn, new Map());
    expect(other.files?.[0]?.name).toBe('garden_report (3).docx');
  });

  it('does not ask for more words on a short one-page report', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const short = { kind: 'report', title: 'Short', theme: 'plain', pages: [{ title: 'Now', blocks: [{ type: 'text', text: 'Invented words.' }] }] };
    const out = await runMakeDocument({ action: 'create', name: 'Short', document: short }, folder, await fixedLook(folder, [0.08, 0.1, 0.8, 0.2]));
    expect(out.text).not.toMatch(/is empty/);
  });

  it('names a last report page that has only a few lines, so the model can move a block back', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'create', name: 'Short', document: plan }, folder, await fixedLook(folder, [0.08, 0.1, 0.8, 0.05]));
    expect(out.text).toMatch(/page 2: the last page has only a few lines/);
  });
});

const nothingDrawn: PageLook = async () => ({ pictures: [], partial: 'LibreOffice is not installed' });

/** A look that draws one blank page, whatever the file has: a report of four short sections comes out as one page. */
function oneDrawn(folder: string): PageLook {
  return async () => {
    const picture = path.join(folder, 'one-page.png');
    const png = new PNG({ width: 300, height: 200 });
    png.data.fill(255);
    await writeFile(picture, PNG.sync.write(png));
    return { pictures: [picture] };
  };
}

/** Writes one picture of the given ink (fractions of the page) per page and returns the look that gives them back. */
async function fixedLook(folder: string, rect: [number, number, number, number]): Promise<PageLook> {
  return async () => {
    const png = new PNG({ width: 300, height: 200 });
    png.data.fill(255);
    const [fx, fy, fw, fh] = rect;
    for (let y = Math.floor(fy * 200); y < Math.floor((fy + fh) * 200); y++)
      for (let x = Math.floor(fx * 300); x < Math.floor((fx + fw) * 300); x++) {
        const i = (y * 300 + x) * 4;
        png.data[i] = 0;
        png.data[i + 1] = 0;
        png.data[i + 2] = 0;
      }
    const picture = path.join(folder, `page-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
    await writeFile(picture, PNG.sync.write(png));
    return { pictures: [picture, picture] };
  };
}

describe('a renamed or moved document', () => {
  it('says plainly what to do when the file was renamed before a page change', async () => {
    const { rename } = await import('node:fs/promises');
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-rename-'));
    const made = await runMakeDocument({ action: 'create', name: 'Brief', document: plan }, folder, nothingDrawn);
    expect(made.failed).toBeFalsy();
    await rename(path.join(folder, 'Brief.docx'), path.join(folder, 'Brief final.docx'));
    const out = await runMakeDocument({ action: 'change', name: 'Brief final.docx', page: 2, replacement: { title: 'Two', blocks: [{ type: 'text', text: 'Again.' }] } }, folder, nothingDrawn);
    expect(out.failed).toBe(true);
    expect(out.text).toMatch(/renamed or moved/);
    expect(out.text).toMatch(/make it again with create/);
  });

});
