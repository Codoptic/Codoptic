import { promises as fs } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { LogFile } from './sources';

/**
 * Helpers for the other agents' SQLite databases. Every database is opened read-only in place: it is never written, its journal
 * mode is never changed, and it is never copied. Callers select only the columns they need (counts, a model name, a time and a
 * project folder), so message text is never read in the first place.
 */

/** Opens a database read-only. A database that does not open, or lacks a column a query names, throws and the file is counted as failed. */
export function openReadOnly(file: string): DatabaseSync {
  return new DatabaseSync(file, { readOnly: true });
}

/**
 * The file as the scan sees it. A live database in WAL mode writes to its `-wal` file first and leaves the main file alone until a
 * checkpoint, so the size and time of both are combined. A symbolic link is refused, so a link cannot send the read elsewhere.
 */
export async function databaseFile(file: string): Promise<LogFile | null> {
  const main = await fs.lstat(file).catch(() => null);
  if (!main || !main.isFile()) return null;
  const wal = await fs.lstat(`${file}-wal`).catch(() => null);
  const walFile = wal?.isFile() ? wal : null;
  return { path: file, size: main.size + (walFile?.size ?? 0), mtimeMs: Math.max(main.mtimeMs, walFile?.mtimeMs ?? 0) };
}

/** The databases among the given paths that exist on this Mac. Missing ones are simply not listed. */
export async function databaseFiles(paths: readonly string[]): Promise<LogFile[]> {
  const found = await Promise.all(paths.map((file) => databaseFile(file)));
  return found.filter((file): file is LogFile => file !== null);
}
