import { describe, expect, it } from 'vitest';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { drawPages } from '../pagePictures';
import { tempDir } from './fixtures';

/** A valid PDF of `count` blank pages, with its cross-reference table computed here. */
function blankPdf(count: number): Buffer {
  const objects: string[] = [];
  const kids = Array.from({ length: count }, (_, i) => `${i + 3} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);
  for (let i = 0; i < count; i++) objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>');
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n `).join('\n')}\n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

describe('drawing the pages of a long PDF', () => {
  it('draws only the pages asked for, and does it quickly for a 500-page PDF', async () => {
    if (process.platform !== 'darwin') return;
    const folder = await tempDir();
    const file = path.join(folder, 'long.pdf');
    await writeFile(file, blankPdf(500));
    const out = path.join(folder, 'pictures');
    const started = Date.now();
    const drawn = await drawPages(file, out, 500, 72, [1, 2, 3]);
    const seconds = (Date.now() - started) / 1000;
    expect(drawn.ok).toBe(true);
    expect(drawn.pictures.map((p) => path.basename(p))).toEqual(['page-01.png', 'page-02.png', 'page-03.png']);
    expect((await readdir(out)).filter((n) => n.endsWith('.png'))).toHaveLength(3);
    expect((await readFile(drawn.pictures[0]!)).subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(seconds).toBeLessThan(60);
  }, 120_000);
});
