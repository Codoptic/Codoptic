import { realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * The path with every symbolic link resolved. A path that does not exist yet keeps its missing tail: the nearest
 * folder that does exist is resolved and the rest is added back. Used wherever "inside the project" must mean where the
 * path really leads, not how it is spelled (QA pass 2, QA2-06).
 */
export function resolveReal(target: string): string {
  const full = path.resolve(target);
  let current = full;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return full;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/** True when `target` is `root` or below it once both are resolved through their links. */
export function isInsideReal(root: string, target: string): boolean {
  const base = resolveReal(root);
  const real = resolveReal(target);
  return real === base || real.startsWith(`${base}${path.sep}`);
}
