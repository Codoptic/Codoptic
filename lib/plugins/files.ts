import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withFileLock } from '../code-space/runtime/fileLock';

/** Codoptic's state folder. CODOPTIC_STATE_DIR moves it, so tests and scripts never touch the person's own files. */
export function stateFolder(): string {
  return process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic');
}

/** Reads a small JSON file. A missing, unreadable or unexpected file gives the empty value, so the page still opens. */
export async function readJsonFile<T>(file: string, empty: () => T, valid: (value: unknown) => value is T): Promise<T> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
    return valid(parsed) ? parsed : empty();
  } catch {
    return empty();
  }
}

/**
 * Changes a small JSON file under a lock: read, change, write a temporary file owner-only, then rename it over the old one. A crash
 * in the middle leaves the old file whole. Returns the file as written.
 */
export async function updateJsonFile<T>(file: string, empty: () => T, valid: (value: unknown) => value is T, change: (value: T) => void): Promise<T> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(file, async () => {
    const current = await readJsonFile(file, empty, valid);
    change(current);
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(temp, file);
    return current;
  });
}

export function isRecordOf(value: unknown, version: number): value is Record<string, unknown> & { apps: Record<string, unknown> } {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && (value as { version?: unknown }).version === version && typeof (value as { apps?: unknown }).apps === 'object' && (value as { apps?: unknown }).apps !== null;
}
