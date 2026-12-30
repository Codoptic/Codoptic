/**
 * Renders a document to PDF with LibreOffice, headless, with its own temporary profile, a time limit, one run at a
 * time, and no macros. When LibreOffice is not installed the result says so; nothing is guessed about the look.
 */
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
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
const TIME_LIMIT_MS = 120_000;
let queue: Promise<unknown> = Promise.resolve();

async function existingFolders(folders: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const f of folders) if (await access(f).then(() => true, () => false)) found.push(f);
  return found;
}

export async function findSoffice(): Promise<string | undefined> {
  for (const candidate of SOFFICE_CANDIDATES) if (await access(candidate).then(() => true, () => false)) return candidate;
  return undefined;
}

export type RenderResult = { ok: true; pdf: Buffer } | { ok: false; reason: string };

/** Converts one file to PDF. Runs one at a time so two renders never fight over the profile. */
export function renderToPdf(file: string): Promise<RenderResult> {
  const next = queue.then(() => convert(file), () => convert(file));
  queue = next.catch(() => undefined);
  return next;
}

async function convert(file: string): Promise<RenderResult> {
  const binary = await findSoffice();
  if (!binary) return { ok: false, reason: 'LibreOffice is not installed, so the look of the file could not be checked' };
  const work = await mkdtemp(path.join(os.tmpdir(), 'render-'));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'lo-profile-'));
  try {
    const folders = await existingFolders(FONT_FOLDERS);
    const fontsConf = path.join(profile, 'fonts.conf');
    await writeFile(fontsConf, fontConfigXml(folders, path.join(profile, 'fc-cache')));
    await run(
      binary,
      ['--headless', '--norestore', '--nolockcheck', '--nodefault', `-env:UserInstallation=file://${profile}`, '--convert-to', 'pdf', '--outdir', work, file],
      { timeout: TIME_LIMIT_MS, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: profile, FONTCONFIG_FILE: fontsConf, NODE_ENV: process.env.NODE_ENV ?? 'production' } },
    );
    const pdfPath = path.join(work, `${path.basename(file).replace(/\.[^.]+$/, '')}.pdf`);
    return { ok: true, pdf: await readFile(pdfPath) };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    return { ok: false, reason: `LibreOffice could not convert the file: ${message.slice(0, 200)}` };
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
  }
}
