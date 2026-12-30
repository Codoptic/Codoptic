/**
 * Opt-in look review: draws five made-up files and every page to PNG. Runs only when ROUND11_OUT names a folder that already
 * exists, for example `ROUND11_OUT=/path/to/folder`. Each file is written as .pptx, its drawn .pdf and one .png per page.
 */
import { describe, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { codesignSlides } from '../codesignSlides';
import { drawWithLibreOffice } from '../../codesign/export/drawnCheck';
import { typicalDeck, hardDeck, grantDeck, typicalFlyer, littleFlyer } from './round11Specs';

const run = promisify(execFile);
const OUT = process.env.ROUND11_OUT;

/** Renders each page of a PDF to a PNG at 150 dpi with PyMuPDF. */
const RENDER = `import sys, pymupdf
pdf, out = sys.argv[1], sys.argv[2]
doc = pymupdf.open(pdf)
for i, page in enumerate(doc, 1):
    page.get_pixmap(dpi=150).save(f"{out}/page-{i:02d}.png")
print(len(doc))`;

describe.skipIf(!OUT)('round 11 look review decks', () => {
  it('writes five files, their drawn PDFs and a PNG per page', async () => {
    const files = [
      { name: 'deck-typical', doc: typicalDeck },
      { name: 'deck-hard', doc: hardDeck },
      { name: 'deck-grant-12', doc: grantDeck },
      { name: 'flyer-typical', doc: typicalFlyer },
      { name: 'flyer-little', doc: littleFlyer },
    ];
    for (const f of files) {
      const out = await codesignSlides(f.doc, new Map());
      if (!out.ok) throw new Error(`${f.name} refused: ${out.errors.join(' ')}`);
      await writeFile(join(OUT!, `${f.name}.pptx`), out.bytes);
      const pdf = await drawWithLibreOffice(new Uint8Array(out.bytes), `${f.name}.pptx`);
      await writeFile(join(OUT!, `${f.name}.pdf`), pdf);
      const pages = join(OUT!, `${f.name}-pages`);
      await mkdir(pages, { recursive: true });
      const pdfPath = join(OUT!, `${f.name}.pdf`);
      const { stdout } = await run('python3', ['-c', RENDER, pdfPath, pages]);
      console.log(`${f.name}: ${stdout.trim()} pages, notes ${out.notes.length}`, out.notes);
    }
  }, 600_000);
});
