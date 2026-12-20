import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The temp folder one run owns (QA pass 3 X7, QA3-13). A shell command writes to it freely and is asked about any other place under
 * /tmp, /private/tmp or /var/folders, so a command cannot overwrite files other programs keep there. The shell gets it as TMPDIR, so
 * npm, node, python and mktemp use it without being told. Never a path the model chooses: the run id is reduced to safe characters.
 */
export function runTempDir(runId: string | undefined, base: string = os.tmpdir()): string {
  const safe = (runId ?? 'shared').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '_').slice(0, 64) || 'shared';
  return path.join(base, `codoptic-${safe}`);
}

/** Creates the folder (private to the user) and returns it. Failing to create it leaves the run with the ordinary temp folder. */
export function ensureRunTempDir(runId: string | undefined, base?: string): string | undefined {
  const dir = runTempDir(runId, base);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch {
    return undefined;
  }
}
