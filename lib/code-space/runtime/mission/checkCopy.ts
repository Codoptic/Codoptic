import { promises as fs } from 'node:fs';
import path from 'node:path';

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
        await fs.copyFile(source, target);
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
