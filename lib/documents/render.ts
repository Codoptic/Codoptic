/**
 * Renders a document to PDF with LibreOffice, headless, with its own temporary profile, a time limit, one run at a
 * time, and no macros. When LibreOffice is not installed the result says so; nothing is guessed about the look.
 */
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const SOFFICE_CANDIDATES = ['/Applications/LibreOffice.app/Contents/MacOS/soffice'];
const TIME_LIMIT_MS = 120_000;
let queue: Promise<unknown> = Promise.resolve();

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
    await run(
      binary,
      ['--headless', '--norestore', '--nolockcheck', '--nodefault', `-env:UserInstallation=file://${profile}`, '--convert-to', 'pdf', '--outdir', work, file],
      { timeout: TIME_LIMIT_MS, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: profile, NODE_ENV: process.env.NODE_ENV ?? 'production' } },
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
