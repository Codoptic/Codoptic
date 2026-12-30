/**
 * Writes the picture program's script into Codoptic's own media folder, from the copy shipped inside the app. This works from
 * a build started in any folder, because it does not depend on where the source files are.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ZIMAGE_RUNNER_SOURCE } from './zimageRunnerSource';

export function materialiseRunnerScript(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'zimageRunner.py');
  const current = existsSync(target) ? readFileSync(target, 'utf8') : null;
  if (current !== ZIMAGE_RUNNER_SOURCE) writeFileSync(target, ZIMAGE_RUNNER_SOURCE, { mode: 0o644 });
  return target;
}
