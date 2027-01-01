import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * The Mac's own folder chooser, for an app's folder field. It is macOS's dialog (osascript, which every Mac has), so it is not tied to
 * any workspace. Typing a path stays possible: a cancelled or failed chooser changes nothing, and says so.
 */
export type FolderChoice = { ok: true; path: string } | { ok: false; says: string };
export type ScriptRunner = (script: string) => Promise<string>;

const SCRIPT = 'POSIX path of (choose folder with prompt "Choose the folder for this app")';
const NOT_CHOSEN = 'No folder was chosen. Type the folder instead.';
const execFileAsync = promisify(execFile);

const runOsascript: ScriptRunner = async (script) => (await execFileAsync('/usr/bin/osascript', ['-e', script], { timeout: 180_000, maxBuffer: 64 * 1024 })).stdout;

/** Opens the chooser and returns the folder as an absolute path, without a trailing slash. */
export async function chooseFolderOnMac(run: ScriptRunner = runOsascript): Promise<FolderChoice> {
  let out: string;
  try {
    out = await run(SCRIPT);
  } catch {
    return { ok: false, says: NOT_CHOSEN };
  }
  const path = out.trim().replace(/\/+$/, '') || '/';
  if (!path.startsWith('/') || path.includes('\0')) return { ok: false, says: NOT_CHOSEN };
  return { ok: true, path };
}
