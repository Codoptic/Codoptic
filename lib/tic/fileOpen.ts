/**
 * Opens a Tic file in its own app on the Mac, or shows it in Finder. The path is checked again here, never taken from the page.
 * Anything that can run, or that opens a web address, is only shown in Finder.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { realFileInside } from './fileServe';

/** Kinds that run code, open a page or a web address when opened. They are shown in Finder, never opened. */
export const RUNS_NEVER: readonly string[] = [
  'app', 'command', 'sh', 'bash', 'zsh', 'pkg', 'mpkg', 'dmg', 'html', 'htm', 'shtml', 'xhtml', 'svg', 'svgz', 'js', 'mjs', 'cjs',
  'py', 'rb', 'pl', 'php', 'jar', 'scpt', 'scptd', 'applescript', 'workflow', 'webloc', 'url', 'terminal', 'tool', 'bat', 'cmd',
  'exe', 'msi', 'ps1', 'plist', 'desktop', 'scr', 'sb',
];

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
  const reveal = want === 'reveal' || RUNS_NEVER.includes(ext);
  try {
    await run('/usr/bin/open', reveal ? ['-R', real] : [real]);
  } catch {
    return { ok: false, why: 'Mac could not open that file.' };
  }
  return { ok: true, action: reveal ? 'reveal' : 'open' };
}
