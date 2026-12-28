import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Cursor names a project's folder after its path, with every run of other characters as one hyphen: `/Users/x/my-app` becomes
 * `Users-x-my-app`. That cannot be undone from the name alone, so it is matched against the folders that are on this Mac.
 */

const slug = (name: string): string => name.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Folders listed for one name. A name that needs more is left as it is. */
const MOST_FOLDERS = 500;

const known = new Map<string, Promise<string>>();

/** Forgets what was found, so each scan looks at the disk as it is then. */
export const forgetCursorProjects = (): void => known.clear();

async function match(encoded: string): Promise<string | null> {
  const names = new Set<string>();
  let listed = 0;
  const visit = async (dir: string, rest: string): Promise<void> => {
    if (names.size > 1 || ++listed > MOST_FOLDERS) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const part = slug(entry.name);
      if (!part || (rest !== part && !rest.startsWith(`${part}-`))) continue;
      const full = path.join(dir, entry.name);
      const folder = entry.isDirectory() || (entry.isSymbolicLink() && (await fs.stat(full).then((stat) => stat.isDirectory(), () => false)));
      if (!folder) continue;
      if (rest === part) names.add(entry.name);
      else await visit(full, rest.slice(part.length + 1));
    }
  };
  await visit(path.sep, encoded);
  // Two folders that write the same way are only safe when they also have the same name.
  return listed <= MOST_FOLDERS && names.size === 1 ? [...names][0]! : null;
}

/** The project's folder name, as the other agents give it, or the encoded name when the folder cannot be told for certain. */
export function cursorProject(encoded: string): Promise<string> {
  let found = known.get(encoded);
  if (!found) {
    found = match(encoded).then((name) => name ?? encoded.replace(/^Users-[^-]+-/, ''));
    known.set(encoded, found);
  }
  return found;
}
