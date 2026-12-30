/**
 * Renders a document to PDF with LibreOffice, headless, with its own temporary profile, a time limit, one run at a
 * time, and no macros. When LibreOffice is not installed the result says so; nothing is guessed about the look.
 */
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { linkFreeCopy, oneAtATime, runSoffice } from './officeRun';

export const SOFFICE_CANDIDATES = ['/Applications/LibreOffice.app/Contents/MacOS/soffice'];
/** Where macOS keeps the fonts Office files name: system, Supplemental (Georgia, Arial, Verdana...), and the user's own. */
export const FONT_FOLDERS = ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental', '/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts')];

/**
 * A fontconfig file that lists the font folders and a cache folder inside the render's own profile. Without it,
 * LibreOffice on this Mac did not find Georgia or Arial and drew Frank Ruhl and Liberation Sans in their place.
 */
export function fontConfigXml(folders: string[], cacheDir: string): string {
  const dirs = folders.map((f) => `  <dir>${f}</dir>`).join('\n');
  return `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n${dirs}\n  <cachedir>${cacheDir}</cachedir>\n</fontconfig>\n`;
}

export async function findSoffice(): Promise<string | undefined> {
  for (const candidate of SOFFICE_CANDIDATES) if (await access(candidate).then(() => true, () => false)) return candidate;
  return undefined;
}

export type RenderResult = { ok: true; pdf: Buffer } | { ok: false; reason: string };

/**
 * Converts one file to PDF. Runs one at a time, on a copy with its links taken out, in the shared profile and sandbox
 * (officeRun.ts). The original file is only read.
 */
export function renderToPdf(file: string): Promise<RenderResult> {
  return oneAtATime(() => convert(file));
}

async function convert(file: string): Promise<RenderResult> {
  const binary = await findSoffice();
  if (!binary) return { ok: false, reason: 'LibreOffice is not installed, so the look of the file could not be checked' };
  const work = await mkdtemp(path.join(os.tmpdir(), 'render-'));
  try {
    const name = path.basename(file);
    const src = path.join(work, 'src');
    const out = path.join(work, 'out');
    await mkdir(src);
    await mkdir(out);
    const copy = path.join(src, name);
    await writeFile(copy, linkFreeCopy(await readFile(file), name));
    await runSoffice(binary, ['--convert-to', 'pdf', '--outdir', out, copy], work);
    const pdfPath = path.join(out, `${name.replace(/\.[^.]+$/, '')}.pdf`);
    return { ok: true, pdf: await readFile(pdfPath) };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    return { ok: false, reason: `LibreOffice could not convert the file: ${message.slice(0, 200)}` };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}
