import { promises as fs } from 'node:fs';
import path from 'node:path';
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
    if (skill.folder && inside(path.resolve(skill.folder), resolved)) return path.resolve(skill.folder);
  }
  return null;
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
