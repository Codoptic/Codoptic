import { promises as fs } from 'node:fs';
import path from 'node:path';
import { analyzeShellCommand } from './shell/parse';

/** A deletion up to this size does not ask: it stays in the project and a copy is kept. "Only ask when it is measurably big" (the user, 26 Dec 2026). */
export const SMALL_FILES = 25;
export const SMALL_BYTES = 5 * 1024 * 1024;

/**
 * What the `rm`s on a line would delete, when all of it is small and inside the project: the files, and every path the
 * shell policy may then let through. Null when anything cannot be told, is large, or belongs to git.
 */
export async function smallDeletion(line: string, root: string, cwd: string): Promise<{ files: string[]; paths: Set<string> } | null> {
  const parsed = analyzeShellCommand(line);
  if (!parsed.ok || parsed.substitutions.length) return null;
  const files: string[] = [];
  const paths = new Set<string>();
  let bytes = 0;
  const realRoot = await fs.realpath(root).catch(() => root);
  const take = async (relative: string): Promise<boolean> => {
    const full = path.join(root, relative);
    const info = await fs.lstat(full).catch(() => null);
    if (!info) return true;
    if (path.basename(relative) === '.git') return false;
    if (info.isDirectory()) {
      for (const name of await fs.readdir(full)) if (!(await take(`${relative}/${name}`))) return false;
    } else if (info.isFile()) {
      files.push(relative);
      bytes += info.size;
    } else return false;
    paths.add(relative);
    return files.length <= SMALL_FILES && bytes <= SMALL_BYTES;
  };
  for (const { argv } of parsed.commands) {
    // Going elsewhere changes what the words after it mean.
    if (argv[0] === 'cd' && path.resolve(cwd, argv[1] ?? '~') !== cwd) return null;
    if (argv[0] !== 'rm') continue;
    for (const word of argv.slice(1)) {
      if (word.startsWith('-')) continue;
      if (/[$`~*?[\]{}!\\]/.test(word)) return null;
      const relative = path.relative(root, path.resolve(cwd, word)).split(path.sep).join('/');
      if (!relative || relative.startsWith('..')) return null;
      // Through a link, the words name one place and the files are in another.
      const parent = await fs.realpath(path.join(root, path.dirname(relative))).catch(() => null);
      if (parent && parent !== path.join(realRoot, path.dirname(relative))) return null;
      if (!(await take(relative))) return null;
    }
  }
  return files.length ? { files, paths } : null;
}
