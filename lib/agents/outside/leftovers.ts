/**
 * Another agent's program runs in a process group of its own, so a Codoptic that is killed or crashes leaves it working.
 * Each one is noted here while it runs, and the next start stops those whose Codoptic has gone.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

interface Note { pid: number; started: string; server: number }

const run = promisify(execFile);
const folder = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'outside-processes');
const file = (pid: number) => path.join(folder(), `${pid}.json`);

/** When this process began, as the system tells it: a number reused later does not match. */
async function startedAt(pid: number): Promise<string> {
  try {
    return (await run('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C' }, timeout: 2_000 })).stdout.trim();
  } catch {
    return '';
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function noteProgram(pid: number, stillRunning: () => boolean): Promise<void> {
  if (process.platform === 'win32') return;
  const started = await startedAt(pid);
  if (!started || !stillRunning()) return;
  try {
    mkdirSync(folder(), { recursive: true, mode: 0o700 });
    writeFileSync(file(pid), JSON.stringify({ pid, started, server: process.pid } satisfies Note), { mode: 0o600 });
  } catch { /* the program still runs; only the clean-up after a crash is lost */ }
}

export function forgetProgram(pid: number): void {
  rmSync(file(pid), { force: true });
}

/** Stops what a Codoptic that is gone left behind. Returns how many it stopped. */
export async function stopLeftoverPrograms(): Promise<number> {
  let names: string[];
  try { names = readdirSync(folder()); } catch { return 0; }
  let stopped = 0;
  for (const name of names) {
    const where = path.join(folder(), name);
    let note: Note;
    try { note = JSON.parse(readFileSync(where, 'utf8')) as Note; } catch { rmSync(where, { force: true }); continue; }
    // Ours, or another running Codoptic's, stays.
    if (note.server === process.pid || alive(note.server)) continue;
    if (note.pid > 1 && (await startedAt(note.pid)) === note.started) {
      try {
        process.kill(-note.pid, 'SIGKILL');
        stopped += 1;
      } catch { /* already gone */ }
    }
    rmSync(where, { force: true });
  }
  return stopped;
}
