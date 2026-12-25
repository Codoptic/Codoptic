import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * Folders whose files never count as a change: the agent's own state, dependencies, caches and build output. Git normally
 * ignores these already; this covers a folder that is not ignored, so a build does not trigger a scheduled run by itself.
 */
const EXCLUDED_SEGMENTS = ['.agent', '.git', '.next', '.codoptic-cache', 'node_modules', 'dist', 'build', 'out', 'coverage'];
/** Larger files are fingerprinted by size and modification time, not read whole, so a huge file does not stall a check. */
const READ_LIMIT_BYTES = 5 * 1024 * 1024;

export function isExcludedPath(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).some((segment) => EXCLUDED_SEGMENTS.includes(segment));
}

/** Tracked and untracked files that git does not ignore. Outside a git repository, every file except the excluded folders. */
async function listProjectFiles(root: string): Promise<string[]> {
  try {
    const { stdout } = await run('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 256 * 1024 * 1024, timeout: 60_000 });
    return stdout.split('\0').filter(Boolean);
  } catch {
    const found: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (EXCLUDED_SEGMENTS.includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else found.push(path.relative(root, full));
      }
    };
    await walk(root);
    return found;
  }
}

/**
 * A fingerprint of the project's files: the same value while nothing changed, a different one after any edit, addition or
 * deletion. Two checks compare equal only when both the names and the contents match.
 */
export async function projectFingerprint(root: string): Promise<string> {
  const files = (await listProjectFiles(root)).filter((file) => !isExcludedPath(file)).sort();
  const hash = createHash('sha256');
  for (const relative of files) {
    hash.update(relative);
    hash.update('\0');
    const full = path.join(root, relative);
    const info = await fs.lstat(full).catch(() => null);
    if (!info) hash.update('deleted');
    else if (!info.isFile()) hash.update(info.isSymbolicLink() ? `link:${await fs.readlink(full).catch(() => '')}` : 'other');
    else if (info.size > READ_LIMIT_BYTES) hash.update(`large:${info.size}:${info.mtimeMs}`);
    else {
      const body = await fs.readFile(full).catch(() => null);
      hash.update(body ? createHash('sha256').update(body).digest('hex') : 'unreadable');
    }
    hash.update('\n');
  }
  return hash.digest('hex');
}
