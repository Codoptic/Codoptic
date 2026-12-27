import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { referencesTokenLocation } from '@/lib/security/tokenReference';
import { processShared } from '@/lib/processShared';
import { isSecretFilePath } from './repoMap';
import type { DiskSkill } from './skillFormat';

/**
 * Reads a file that belongs to a loaded skill: a reference or a template in the skill's own folder (audit F7). Read only, inside that
 * folder, links not followed, secret files refused. A skill's files are its own words, so the model gets them as data, framed.
 */
export const MAX_SKILL_FILE_CHARS = 64 * 1024;

function inside(folder: string, target: string): boolean {
  return target === folder || target.startsWith(`${folder}${path.sep}`);
}

/** The loaded skill whose folder holds this absolute path, if any. */
export function skillFolderFor(target: string, skills: readonly DiskSkill[]): string | null {
  if (!path.isAbsolute(target)) return null;
  const resolved = path.resolve(target);
  for (const skill of skills) {
    if (!skill.folder) continue;
    const folder = path.resolve(skill.folder);
    if (inside(folder, resolved)) return folder;
    const copy = copies.get(folder)?.path;
    if (copy && inside(copy, resolved)) return copy;
  }
  return null;
}

/** Working copies of skill folders, by the folder they were made from. */
const copies = processShared('skill-working-copies', () => new Map<string, { path: string; version: string }>());
const COPY_LIMITS = { files: 500, bytes: 20 * 1024 * 1024 };

/**
 * The person's skills lie beside Codoptic's own trust records and plugin hooks, a place no command the model writes may touch. So a
 * skill that comes with references or scripts gave the agent a path it was refused at. It works from a copy instead: plain files
 * only, in a temporary folder. What it does there never reaches the original. Null when no copy is needed or one cannot be made.
 */
export async function skillWorkingCopy(skill: DiskSkill): Promise<string | null> {
  if (!skill.folder) return null;
  const folder = path.resolve(skill.folder);
  if (!referencesTokenLocation(folder)) return null;
  const files: Array<{ rel: string; mode: number }> = [];
  const seen = createHash('sha256');
  let bytes = 0;
  const walk = async (rel: string): Promise<void> => {
    for (const entry of (await fs.readdir(path.join(folder, rel), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const at = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.name.startsWith('.') || isSecretFilePath(at)) continue;
      if (entry.isDirectory()) await walk(at);
      else if (entry.isFile()) {
        const stat = await fs.lstat(path.join(folder, at));
        bytes += stat.size;
        files.push({ rel: at, mode: stat.mode });
        seen.update(`${at}:${stat.size}:${stat.mtimeMs}\n`);
        if (files.length > COPY_LIMITS.files || bytes > COPY_LIMITS.bytes) throw new Error('too large to copy');
      }
    }
  };
  try {
    await walk('');
    const version = seen.digest('hex');
    const before = copies.get(folder);
    // Made afresh when the skill changed, or when the system cleared the temporary folder.
    if (before?.version === version && (await fs.stat(path.join(before.path, 'SKILL.md')).then(() => true, () => false))) return before.path;
    const made = path.join(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-skill-'))), path.basename(folder));
    for (const file of files) {
      const to = path.join(made, file.rel);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(path.join(folder, file.rel), to);
      await fs.chmod(to, file.mode & 0o755);
    }
    copies.set(folder, { path: made, version });
    return made;
  } catch {
    return null;
  }
}

export async function readSkillFile(folder: string, target: string): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  const resolved = path.resolve(target);
  const relative = path.relative(folder, resolved).split(path.sep).join('/');
  if (isSecretFilePath(relative)) return { ok: false, reason: `${relative} holds secrets` };
  let stat;
  try {
    stat = await fs.lstat(resolved);
  } catch {
    return { ok: false, reason: `${relative} does not exist` };
  }
  if (stat.isSymbolicLink()) return { ok: false, reason: `${relative} is a link, and links are not followed` };
  if (!stat.isFile()) return { ok: false, reason: `${relative} is not a file` };
  // The folder itself is compared by its real location, so a folder that is a link is not followed either.
  const realFolder = await fs.realpath(folder).catch(() => folder);
  const real = await fs.realpath(resolved).catch(() => resolved);
  if (!inside(realFolder, real)) return { ok: false, reason: `${relative} is outside the skill's folder` };
  if (stat.size > MAX_SKILL_FILE_CHARS * 4) return { ok: false, reason: `${relative} is larger than ${MAX_SKILL_FILE_CHARS} characters` };
  const text = await fs.readFile(resolved, 'utf8');
  return { ok: true, text: text.length > MAX_SKILL_FILE_CHARS ? `${text.slice(0, MAX_SKILL_FILE_CHARS)}\n(cut at ${MAX_SKILL_FILE_CHARS} characters)` : text };
}
