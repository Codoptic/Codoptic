import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createDocument } from '../index';
import { findSoffice, renderToPdf } from '../render';
import { drawPdfPages, pdfPageTextsResult } from '../pdfJxa';

const run = promisify(execFile);

/** Joins the parts into one PDF of at most 300 pages, with PDFKit through osascript (a document holds 60 pages). */
const MERGE_JXA = `
ObjC.import('Foundation');
ObjC.import('PDFKit');
function run(argv) {
  const out = $.PDFDocument.alloc.init;
  let n = 0;
  for (let p = 0; p < 5; p++) {
    const src = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0] + '/part' + p + '.pdf'));
    const c = Number(src.pageCount);
    for (let i = 0; i < c && n < 300; i++) { out.insertPageAtIndex(src.pageAtIndex(i), n); n++; }
  }
  return JSON.stringify({ pages: n, ok: out.writeToURL($.NSURL.fileURLWithPath(argv[1])) });
}
`;

/** Five 60-page reports, each drawn to PDF by LibreOffice, merged into one 300-page PDF. */
async function longPdf(dir: string): Promise<string> {
  for (let part = 0; part < 5; part++) {
    const pages = Array.from({ length: 60 }, (_, i) => ({ title: `Part ${part * 60 + i + 1}`, newPage: true, blocks: [{ type: 'text' as const, text: `Invented page ${part * 60 + i + 1} with a few words.` }] }));
    const made = await createDocument({ kind: 'report', title: `Long ${part}`, theme: 'plain', pages }, dir, `part${part}`);
    expect(made.ok, JSON.stringify(made.errors)).toBe(true);
    const rendered = await renderToPdf(made.path!);
    expect(rendered.ok).toBe(true);
    await writeFile(path.join(dir, `part${part}.pdf`), (rendered as { pdf: Buffer }).pdf);
  }
  const script = path.join(dir, 'merge.js');
  await writeFile(script, MERGE_JXA);
  const out = path.join(dir, 'long300.pdf');
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', script, dir, out], { timeout: 120_000 });
  expect(JSON.parse(stdout.trim())).toEqual({ pages: 300, ok: true });
  return out;
}

describe('PDF reading limits', () => {
  it('reads every page of a 300-page PDF, and draws only the page asked for', async () => {
    if (!(await findSoffice())) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pdf-300-'));
    const file = await longPdf(dir);
    const r = await pdfPageTextsResult(await readFile(file));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.texts).toHaveLength(300);
    expect(r.texts.join('\n')).toContain('Invented page 240');
    const one = await drawPdfPages(file, dir, 72, [300]);
    expect(one.map((f) => path.basename(f))).toEqual(['page-300.png']);
  }, 400_000);

  it('says a password-protected PDF is locked, and does not return empty text', async () => {
    if (!(await findSoffice())) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pdf-locked-'));
    const made = await createDocument({ kind: 'report', title: 'Locked', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented words.' }] }] }, dir, 'source');
    expect(made.ok).toBe(true);
    // LibreOffice writes the password into the PDF; PDFKit's own write did not encrypt in a check on this Mac.
    const profile = await mkdtemp(path.join(os.tmpdir(), 'lo-profile-'));
    await run('/Applications/LibreOffice.app/Contents/MacOS/soffice', [`-env:UserInstallation=file://${profile}`, '--headless', '--norestore', '--convert-to', 'pdf:writer_pdf_Export:{"EncryptFile":{"type":"boolean","value":"true"},"DocumentOpenPassword":{"type":"string","value":"invented-pass"}}', '--outdir', dir, made.path!], { timeout: 120_000 });
    const locked = await readFile(path.join(dir, 'source.pdf'));
    const r = await pdfPageTextsResult(locked);
    expect(r.ok).toBe(false);
    expect(r.ok === false ? r.reason : '').toMatch(/locked with a password/);
  }, 200_000);
});
