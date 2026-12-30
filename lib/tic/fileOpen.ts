/**
 * Opens a Tic file in its own app on the Mac, or shows it in Finder. The path is checked again here, never taken from the page.
 * Only documents, pictures, sound and video open; every other kind is shown in Finder.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { realFileInside } from './fileServe';

/**
 * The only kinds that open: documents, pictures, sound and video, which an app shows. Everything else is shown in Finder, because
 * a list of dangerous kinds always misses one (a program with no extension runs in Terminal, and .docm can carry macros).
 */
export const OPENS: ReadonlySet<string> = new Set([
  'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'txt', 'md', 'csv', 'tsv', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'tiff',
  'mp3', 'm4a', 'wav', 'mp4', 'mov',
]);

export type OpenResult = { ok: true; action: 'open' | 'reveal' } | { ok: false; why: string };
export type Runner = (command: string, args: string[]) => Promise<void>;

/** Runs the macOS open tool, which hands the file to the app macOS picks for it. Never a shell. */
export const runOpen: Runner = (command, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`open exited ${code}`))));
  });

export async function openTicFile(folder: string, rel: string, want: 'open' | 'reveal', run: Runner = runOpen): Promise<OpenResult> {
  const real = await realFileInside(folder, rel);
  if (!real) return { ok: false, why: 'That file is no longer in your Tic folder.' };
  const ext = path.extname(real).slice(1).toLowerCase();
  const reveal = want === 'reveal' || !OPENS.has(ext);
  try {
    await run('/usr/bin/open', reveal ? ['-R', real] : [real]);
  } catch {
    return { ok: false, why: 'Mac could not open that file.' };
  }
  return { ok: true, action: reveal ? 'reveal' : 'open' };
}
