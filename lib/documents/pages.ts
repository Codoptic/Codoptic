/** Page count of a Word or PowerPoint file, through LibreOffice's PDF. Undefined when LibreOffice is not installed. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getDocumentProxy } from 'unpdf';
import { renderToPdf } from './render';

export async function countPages(file: string): Promise<number | undefined> {
  const pdf = await renderToPdf(file);
  if (!pdf.ok) return undefined;
  const proxy = await getDocumentProxy(new Uint8Array(pdf.pdf));
  return proxy.numPages;
}

/** Same as countPages for bytes that are not yet a file. */
export async function countPagesOfBytes(bytes: Buffer, ext: string): Promise<number | undefined> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pages-'));
  try {
    const file = path.join(dir, `check.${ext}`);
    await writeFile(file, bytes);
    return await countPages(file);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
