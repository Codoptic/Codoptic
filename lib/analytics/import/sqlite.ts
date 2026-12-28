import { closeSync, existsSync, openSync, promises as fs, readSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import type { LogFile } from './sources';

/**
 * Helpers for the other agents' SQLite databases. Every database is opened read-only in place: it is never written, its journal
 * mode is never changed, and it is never copied. Callers select only the columns they need (counts, a model name, a time and a
 * project folder), so message text is never read in the first place.
 */

/** Bytes 18 and 19 of the file header are 2 when the database is in WAL mode. */
function inWalMode(file: string): boolean {
  let handle: number | null = null;
  try {
    handle = openSync(file, 'r');
    const header = Buffer.alloc(20);
    return readSync(handle, header, 0, 20, 0) === 20 && (header[18] === 2 || header[19] === 2);
  } catch {
    return false;
  } finally {
    if (handle !== null) closeSync(handle);
  }
}

export interface OpenDatabase {
  db: DatabaseSync;
  /** Throws when the file was written while it was read without locks, so a half-written state is never counted. */
  settled(): void;
}

/**
 * Opens a database read-only. A database that does not open, or lacks a column a query names, throws and the file is counted as failed.
 *
 * A read-only open of a WAL database with no `-wal` file still makes SQLite create `-wal` and `-shm` beside it. Such a database is
 * wholly in its main file, so it is opened as immutable, which creates nothing and takes no lock.
 */
export function openReadOnly(file: string): OpenDatabase {
  if (!existsSync(`${file}-wal`) && inWalMode(file)) {
    const address = pathToFileURL(file);
    address.search = '?immutable=1';
    const before = statSync(file).mtimeMs;
    return {
      db: new DatabaseSync(address, { readOnly: true }),
      settled: () => {
        if (existsSync(`${file}-wal`) || statSync(file).mtimeMs !== before) throw new Error('The database changed while it was read.');
      },
    };
  }
  return { db: new DatabaseSync(file, { readOnly: true }), settled: () => {} };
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
