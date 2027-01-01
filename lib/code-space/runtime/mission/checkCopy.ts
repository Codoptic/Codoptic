import { promises as fs, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { projectStatePath } from '../../projectStateDir';

/**
 * A copy of a project's sources, for a check that runs while the agent is still editing the project (W1). The copy is made
 * without the folders that hold caches, builds' own output, version history and secrets; a dependency folder is linked, not copied.
 * The check runs in the copy, so it never writes into a file the agent is changing. Null when the project is too large to copy.
 */

/** Folders a check does not need a copy of. Their names are skipped at any depth. */
const SKIPPED = new Set(['.git', '.codoptic', '.next', '.turbo', '.cache', '.venv', 'venv', '__pycache__', '.gradle', '.dart_tool', '.tox', 'coverage', 'target', 'Pods']);
const DEPENDENCIES = 'node_modules';
/** A check copy above this many bytes is not made: the goal then says the check runs at the end instead. */
export const CHECK_COPY_MAX_BYTES = 300 * 1024 * 1024;

class TooLarge extends Error {}

/** Files with secrets in their names are never copied, whatever the check reads (they are still in the project for the real run). */
const secretName = (name: string) => /^\.env(\..*)?$/.test(name);

/** Copies the sources of `root` to `dest`. Returns false when the copy would be too large; `dest` is then removed. */
export async function copySourcesForCheck(root: string, dest: string, maxBytes = CHECK_COPY_MAX_BYTES): Promise<boolean> {
  let total = 0;
  const walk = async (from: string, to: string): Promise<void> => {
    await fs.mkdir(to, { recursive: true });
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      const source = path.join(from, entry.name);
      const target = path.join(to, entry.name);
      if (entry.name === DEPENDENCIES && entry.isDirectory()) {
        await fs.symlink(source, target, 'dir').catch(() => undefined);
      } else if (SKIPPED.has(entry.name) || (entry.isFile() && secretName(entry.name))) {
        continue;
      } else if (entry.isDirectory()) {
        await walk(source, target);
      } else if (entry.isSymbolicLink()) {
        await fs.symlink(await fs.readlink(source), target).catch(() => undefined);
      } else if (entry.isFile()) {
        total += (await fs.stat(source)).size;
        if (total > maxBytes) throw new TooLarge();
        // A clone where the disk allows it (APFS): it takes no space until a file changes. Elsewhere it is an ordinary copy.
        await fs.copyFile(source, target, fsConstants.COPYFILE_FICLONE);
      }
    }
  };
  try {
    await walk(root, dest);
    return true;
  } catch (error) {
    await fs.rm(dest, { recursive: true, force: true }).catch(() => undefined);
    if (error instanceof TooLarge) return false;
    throw error;
  }
}

/** Where the copies of a project's checks are made. */
export function copiesFolder(root: string): string {
  return projectStatePath(root, 'checks');
}

/** Copies being used by a check that is running now, by folder. Never removed. */
export const copiesInUse = new Set<string>();

/** A copy is kept this long at most: a check ends well before, so an older one was left by a run that crashed. */
const STALE_COPY_MS = 15 * 60_000;

/**
 * Removes the copies a run left behind when it crashed or the server stopped (W1 review 6). A copy in use, or one made less than
 * fifteen minutes ago (another run of this project may be checking it), is kept. Names end in the time they were made.
 */
export async function removeStaleCopies(root: string, now = Date.now()): Promise<number> {
  const folder = copiesFolder(root);
  let removed = 0;
  for (const name of await fs.readdir(folder).catch(() => [] as string[])) {
    const full = path.join(folder, name);
    const made = Number(/-(\d+)$/.exec(name)?.[1] ?? 0);
    if (copiesInUse.has(full) || now - made < STALE_COPY_MS) continue;
    await fs.rm(full, { recursive: true, force: true }).catch(() => undefined);
    removed += 1;
  }
  return removed;
}

const MISSING_FILE = /ENOENT|No such file or directory|Cannot find (?:module|package)|FileNotFoundError|not a git repository/;
const LEFT_OUT_PATH = /(?:^|[\s'"`(=/\\])(\.env(?:\.[\w.-]+)?|\.git|dist|build|\.next|coverage|target|\.venv|__pycache__)(?=[\s'"`):,/\\]|$)/;
/** A line of the test tool's own stack, or of a dependency, is never a sign of what the copy left out. */
const STACK_OR_TOOL = /node_modules|\bat\s+\S+\s+\(|\.(?:js|ts|mjs|cjs|py):\d+/;

/**
 * Whether the sandbox stopped a write during a check in the copy. The copy's dependency folders are links into the project, which is
 * closed to it, so an install that changes them stops there: that says nothing about the work.
 */
export function stoppedBySandbox(output: string): boolean {
  return /\bEPERM\b|\bEROFS\b|Operation not permitted|Read-only file system/i.test(output);
}

/**
 * Whether a failure is caused by the copy: one line names a missing file under a folder the copy leaves out (W1 review). A line that
 * only says "not found" about an item, or that is in a dependency or a stack, does not count.
 */
export function failureFromLeftOut(output: string): boolean {
  return output.split('\n').some((line) => MISSING_FILE.test(line) && LEFT_OUT_PATH.test(line) && !STACK_OR_TOOL.test(line));
}
