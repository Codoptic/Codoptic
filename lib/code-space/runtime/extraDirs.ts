import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_EXTRA_DIRS = 8;

const BLOCKED = new Set(['/', '/etc', '/usr', '/bin', '/sbin', '/System', '/private', '/private/etc', '/var', '/dev']);

function blocked(real: string): string | null {
  if (BLOCKED.has(real)) return 'That folder is a system folder.';
  const home = os.homedir();
  if (real === home) return 'Name a folder inside your home folder, not the home folder itself.';
  for (const secret of ['.ssh', '.aws', '.gnupg', '.codoptic']) {
    const held = path.join(home, secret);
    if (real === held || real.startsWith(`${held}${path.sep}`)) return 'That folder holds credentials.';
  }
  return null;
}

/** Accept a folder the person named, or say why it cannot be added. */
export async function acceptExtraDir(projectRoot: string, raw: string): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
  const named = raw.trim();
  if (!named) return { ok: false, reason: 'Name the folder: /add-dir <path>' };
  const resolved = path.resolve(projectRoot, named);
  let real: string;
  try {
    real = await fs.realpath(resolved);
  } catch {
    return { ok: false, reason: `There is no folder at ${resolved}.` };
  }
  const stat = await fs.stat(real).catch(() => null);
  if (!stat?.isDirectory()) return { ok: false, reason: `${real} is not a folder.` };
  const project = await fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));
  if (real === project) return { ok: false, reason: 'That is already this project.' };
  const why = blocked(real);
  if (why) return { ok: false, reason: why };
  return { ok: true, path: real };
}

export function extraDirNote(dirs: readonly string[]): string {
  if (!dirs.length) return '';
  return `Folders added to this conversation, named by absolute path:\n${dirs.map((dir) => `- ${dir}`).join('\n')}`;
}

export function mergeExtraDirs(saved: readonly string[] | undefined, added: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const dir of [...(saved ?? []), ...(added ?? [])]) {
    const resolved = path.resolve(dir);
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out.slice(0, MAX_EXTRA_DIRS);
}
