import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { processShared } from '@/lib/processShared';
import { usageEnabled, usageStateDir } from '../ledger';
import type { ImportRow } from './sources';

/**
 * The imported counts, in a SQLite file of their own (usage-sources.sqlite), so the usage ledger and its schema are not touched.
 * One row per model reply or per session file, with the file it came from. Turning a source off deletes its rows in the same
 * transaction that checks it is still on, so a scan that was running cannot add rows after that.
 */

const CONNECTION_PRAGMAS = 'PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;';
const MIGRATIONS: ReadonlyArray<(db: DatabaseSync) => void> = [
  (db) => {
    db.exec(`
      CREATE TABLE source_state (
        source TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        enabled_at INTEGER,
        last_scan_at INTEGER,
        last_scan_ms INTEGER,
        last_files_read INTEGER,
        last_files_cached INTEGER,
        last_error TEXT
      ) WITHOUT ROWID;
      CREATE TABLE file_state (
        source TEXT NOT NULL,
        file_key TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms REAL NOT NULL,
        PRIMARY KEY (source, file_key)
      ) WITHOUT ROWID;
      CREATE TABLE import_rows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        file_key TEXT NOT NULL,
        reply_key TEXT,
        day TEXT NOT NULL,
        agent TEXT NOT NULL,
        model TEXT NOT NULL,
        project TEXT NOT NULL,
        session TEXT NOT NULL,
        replies INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cache_read INTEGER NOT NULL,
        cache_write INTEGER NOT NULL
      );
      CREATE INDEX import_rows_by_file ON import_rows (source, file_key);
      CREATE INDEX import_rows_by_day ON import_rows (day, agent);
      CREATE UNIQUE INDEX import_rows_by_reply ON import_rows (source, reply_key) WHERE reply_key IS NOT NULL;
    `);
  },
  // The sessions Codoptic ran in another agent, by the same short name the log reader gives them.
  (conn) => {
    conn.exec('CREATE TABLE own_sessions (agent TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY (agent, session)) WITHOUT ROWID');
  },
  // Cursor's transcripts are now counted in tokens: forget what was read from them, so the next scan reads them again.
  (conn) => {
    conn.exec(`
      CREATE INDEX import_rows_by_session ON import_rows (agent, session);
      DELETE FROM import_rows WHERE source = 'cursor';
      DELETE FROM file_state WHERE source = 'cursor';
      UPDATE source_state SET last_scan_at = NULL WHERE source = 'cursor';
    `);
  },
];

/**
 * The rows that count. Sessions Codoptic ran are left out, as its own record already has them. So is a Cursor conversation that
 * Grok Build also holds: it is counted once, from Grok Build, which keeps more of it.
 */
export const COUNTED = `NOT EXISTS (SELECT 1 FROM own_sessions o WHERE o.agent = import_rows.agent AND o.session = import_rows.session)
  AND NOT (import_rows.agent = 'cursor' AND EXISTS (SELECT 1 FROM import_rows g WHERE g.agent = 'grok' AND g.session = import_rows.session))`;

/** Remembers that this agent session was run by Codoptic. `session` is the hashed name, never the id itself. */
export function noteOwnSession(agent: string, session: string): void {
  // Counting must never stop the run it counts.
  try {
    importStore()?.prepare('INSERT OR IGNORE INTO own_sessions (agent, session) VALUES (?, ?)').run(agent, session);
  } catch (error) {
    console.error('[usage] a session could not be noted', error instanceof Error ? error.message : 'failed');
  }
}

const shared = processShared('analytics.import.store', () => ({ db: null as DatabaseSync | null, disabled: false }));
const storeFile = (): string => path.join(usageStateDir(), 'usage-sources.sqlite');

function migrate(conn: DatabaseSync): void {
  const version = Number((conn.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  if (version > MIGRATIONS.length) throw new Error('The imported-usage record was written by a newer Codoptic.');
  for (let step = version; step < MIGRATIONS.length; step++) {
    conn.exec('BEGIN IMMEDIATE');
    try {
      MIGRATIONS[step]!(conn);
      conn.exec(`PRAGMA user_version = ${step + 1}`);
      conn.exec('COMMIT');
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
  }
}

/** The connection, or null when no record is kept (under tests without a state folder, or when the file cannot be opened). */
export function importStore(): DatabaseSync | null {
  if (shared.db) return shared.db;
  if (shared.disabled || !usageEnabled()) return null;
  try {
    mkdirSync(usageStateDir(), { recursive: true });
    const conn = new DatabaseSync(storeFile());
    try {
      conn.exec(CONNECTION_PRAGMAS);
      migrate(conn);
    } catch (error) {
      conn.close();
      throw error;
    }
    shared.db = conn;
    return conn;
  } catch (error) {
    shared.disabled = true;
    console.error('[usage] the imported-usage record could not be opened', error instanceof Error ? error.message : 'failed');
    return null;
  }
}

export interface SourceMeta {
  enabled: boolean;
  enabledAt: number | null;
  lastScanAt: number | null;
  lastScanMs: number | null;
  lastFilesRead: number | null;
  lastFilesCached: number | null;
  lastError: string | null;
}

export function sourceMeta(source: string): SourceMeta {
  const conn = importStore();
  const row = conn?.prepare('SELECT * FROM source_state WHERE source = ?').get(source) as Record<string, unknown> | undefined;
  return {
    enabled: Number(row?.enabled ?? 0) === 1,
    enabledAt: row?.enabled_at == null ? null : Number(row.enabled_at),
    lastScanAt: row?.last_scan_at == null ? null : Number(row.last_scan_at),
    lastScanMs: row?.last_scan_ms == null ? null : Number(row.last_scan_ms),
    lastFilesRead: row?.last_files_read == null ? null : Number(row.last_files_read),
    lastFilesCached: row?.last_files_cached == null ? null : Number(row.last_files_cached),
    lastError: row?.last_error == null ? null : String(row.last_error),
  };
}

export function enabledSources(): string[] {
  const conn = importStore();
  if (!conn) return [];
  return (conn.prepare('SELECT source FROM source_state WHERE enabled = 1 ORDER BY source').all() as Array<{ source: string }>).map((row) => row.source);
}

/** Turns a source on. Its rows stay as they are; a scan fills them. */
export function turnOn(source: string, at: number): void {
  importStore()?.prepare(
    'INSERT INTO source_state (source, enabled, enabled_at) VALUES (?, 1, ?) ON CONFLICT (source) DO UPDATE SET enabled = 1, enabled_at = excluded.enabled_at',
  ).run(source, at);
}

/** Turns a source off and deletes everything read from it, in one transaction. */
export function turnOff(source: string): number {
  const conn = importStore();
  if (!conn) return 0;
  conn.exec('BEGIN IMMEDIATE');
  try {
    const rows = conn.prepare('DELETE FROM import_rows WHERE source = ?').run(source);
    conn.prepare('DELETE FROM file_state WHERE source = ?').run(source);
    conn.prepare('UPDATE source_state SET enabled = 0, enabled_at = NULL, last_files_read = NULL, last_files_cached = NULL WHERE source = ?').run(source);
    conn.exec('COMMIT');
    return Number(rows.changes);
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

/** Forgets every file of a source, so the next scan reads all of them again. */
export function forgetFiles(source: string): void {
  const conn = importStore();
  if (!conn) return;
  conn.exec('BEGIN IMMEDIATE');
  try {
    conn.prepare('DELETE FROM import_rows WHERE source = ?').run(source);
    conn.prepare('DELETE FROM file_state WHERE source = ?').run(source);
    conn.exec('COMMIT');
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

export function cachedFiles(source: string): Map<string, { size: number; mtimeMs: number }> {
  const conn = importStore();
  const out = new Map<string, { size: number; mtimeMs: number }>();
  if (!conn) return out;
  for (const row of conn.prepare('SELECT file_key, size, mtime_ms FROM file_state WHERE source = ?').all(source) as Array<{ file_key: string; size: number; mtime_ms: number }>) {
    out.set(row.file_key, { size: Number(row.size), mtimeMs: Number(row.mtime_ms) });
  }
  return out;
}

/** Drops the files that are no longer there, with their rows. Returns how many files went. */
export function dropFiles(source: string, keep: Set<string>): number {
  const conn = importStore();
  if (!conn) return 0;
  const gone = [...cachedFiles(source).keys()].filter((key) => !keep.has(key));
  if (!gone.length) return 0;
  conn.exec('BEGIN IMMEDIATE');
  try {
    for (const key of gone) {
      conn.prepare('DELETE FROM import_rows WHERE source = ? AND file_key = ?').run(source, key);
      conn.prepare('DELETE FROM file_state WHERE source = ? AND file_key = ?').run(source, key);
    }
    conn.exec('COMMIT');
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
  return gone.length;
}

/**
 * Replaces one file's rows. Returns false, and writes nothing, when the source is off by now. A reply the record already has (from
 * another file) is skipped, so one reply is never counted twice.
 */
export function replaceFile(source: string, fileKey: string, size: number, mtimeMs: number, rows: ImportRow[]): boolean {
  const conn = importStore();
  if (!conn) return false;
  conn.exec('BEGIN IMMEDIATE');
  try {
    const on = conn.prepare('SELECT enabled FROM source_state WHERE source = ?').get(source) as { enabled: number } | undefined;
    if (!on || Number(on.enabled) !== 1) {
      conn.exec('ROLLBACK');
      return false;
    }
    conn.prepare('DELETE FROM import_rows WHERE source = ? AND file_key = ?').run(source, fileKey);
    const insert = conn.prepare(
      `INSERT OR IGNORE INTO import_rows (source, file_key, reply_key, day, agent, model, project, session, replies, input_tokens, output_tokens, cache_read, cache_write)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const row of rows) {
      insert.run(source, fileKey, row.replyKey, row.day, row.agent, row.model, row.project, row.session, row.replies, row.input, row.output, row.cacheRead, row.cacheWrite);
    }
    conn.prepare(
      'INSERT INTO file_state (source, file_key, size, mtime_ms) VALUES (?,?,?,?) ON CONFLICT (source, file_key) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms',
    ).run(source, fileKey, size, mtimeMs);
    conn.exec('COMMIT');
    return true;
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

export function recordScan(source: string, scan: { at: number; ms: number; read: number; cached: number; error: string | null }): void {
  importStore()?.prepare(
    `INSERT INTO source_state (source, enabled, last_scan_at, last_scan_ms, last_files_read, last_files_cached, last_error) VALUES (?, 0, ?, ?, ?, ?, ?)
     ON CONFLICT (source) DO UPDATE SET last_scan_at = excluded.last_scan_at, last_scan_ms = excluded.last_scan_ms,
       last_files_read = excluded.last_files_read, last_files_cached = excluded.last_files_cached, last_error = excluded.last_error`,
  ).run(source, scan.at, scan.ms, scan.read, scan.cached, scan.error);
}

export function rowSpan(source: string): { rows: number; firstDay: string | null; lastDay: string | null } {
  const conn = importStore();
  const row = conn?.prepare('SELECT COUNT(*) AS rows, MIN(day) AS first, MAX(day) AS last FROM import_rows WHERE source = ?').get(source) as { rows: number; first: string | null; last: string | null } | undefined;
  return { rows: Number(row?.rows ?? 0), firstDay: row?.first ?? null, lastDay: row?.last ?? null };
}

/** Test code only: closes the file so a test starts with its own folder. */
export function resetImportStoreForTests(): void {
  shared.db?.close();
  shared.db = null;
  shared.disabled = false;
}
