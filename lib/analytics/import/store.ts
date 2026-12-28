import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { processShared } from '@/lib/processShared';
import { usageEnabled, usageStateDir } from '../ledger';
import type { ImportRow, SourceDefinition } from './sources';

/**
 * The imported counts, in a SQLite file of their own (usage-sources.sqlite), so the usage ledger and its schema are not touched.
 * One row per model reply, or per session and day it grew on, with the file it came from. Turning a source off deletes its rows in the same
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
  // Each row keeps its file's own id beside the conversation it is counted under. Cursor and Grok Build files are marked to be
  // read again; their rows stay until the new reading replaces them.
  (conn) => {
    conn.exec(`
      ALTER TABLE import_rows ADD COLUMN own TEXT NOT NULL DEFAULT '';
      ALTER TABLE import_rows ADD COLUMN parent TEXT NOT NULL DEFAULT '';
      ALTER TABLE import_rows ADD COLUMN child INTEGER NOT NULL DEFAULT 0;
      UPDATE import_rows SET own = session, parent = session;
      CREATE INDEX import_rows_by_own ON import_rows (agent, own);
      CREATE INDEX own_sessions_by_session ON own_sessions (session);
      CREATE TABLE session_links (
        source TEXT NOT NULL,
        file_key TEXT NOT NULL,
        child TEXT NOT NULL,
        parent TEXT NOT NULL,
        PRIMARY KEY (source, file_key, child)
      ) WITHOUT ROWID;
      UPDATE file_state SET size = -1 WHERE source IN ('cursor', 'grok');
      UPDATE source_state SET last_scan_at = NULL WHERE source IN ('cursor', 'grok');
    `);
  },
];

/**
 * The rows that count. Sessions Codoptic ran are left out, as its own record already has them; Cursor and Grok Build name a
 * session the same way, so one noted for either is left out of both. A Cursor file whose id Grok Build also holds is counted once,
 * from Grok Build, which keeps more of it.
 */
export const COUNTED = `NOT EXISTS (SELECT 1 FROM own_sessions o WHERE o.session IN (import_rows.session, import_rows.own)
    AND (o.agent = import_rows.agent OR (o.agent IN ('cursor', 'grok') AND import_rows.agent IN ('cursor', 'grok'))))
  AND NOT (import_rows.agent = 'cursor' AND EXISTS (SELECT 1 FROM import_rows g WHERE g.agent = 'grok' AND g.own = import_rows.own))`;

/**
 * Puts each Cursor and Grok Build row under the conversation at the top of its chain of parents. A parent is known from Grok
 * Build's own state, or from the folder of Cursor's file for the same id. A sub-agent with no known parent is under none ('').
 */
export function resolveParents(): void {
  const conn = importStore();
  if (!conn) return;
  const parents = new Map<string, string>();
  const links = conn
    .prepare(`SELECT own AS child, parent FROM import_rows WHERE agent = 'cursor' AND parent <> own
      UNION ALL SELECT child, parent FROM session_links`)
    .all() as Array<{ child: string; parent: string }>;
  for (const link of links) if (link.child !== link.parent) parents.set(link.child, link.parent);
  const rows = conn
    .prepare(`SELECT own, MAX(child) AS child, MIN(session) AS low, MAX(session) AS high FROM import_rows WHERE agent IN ('cursor', 'grok') GROUP BY own`)
    .all() as Array<{ own: string; child: number; low: string; high: string }>;
  const update = conn.prepare(`UPDATE import_rows SET session = ? WHERE agent IN ('cursor', 'grok') AND own = ?`);
  conn.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      let top = row.own;
      const seen = new Set([top]);
      for (let next = parents.get(top); next && !seen.has(next); next = parents.get(next)) {
        top = next;
        seen.add(top);
      }
      const session = top !== row.own ? top : Number(row.child) ? '' : row.own;
      if (row.low !== session || row.high !== session) update.run(session, row.own);
    }
    conn.exec('COMMIT');
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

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
    conn.prepare('DELETE FROM session_links WHERE source = ?').run(source);
    conn.prepare('UPDATE source_state SET enabled = 0, enabled_at = NULL, last_files_read = NULL, last_files_cached = NULL WHERE source = ?').run(source);
    conn.exec('COMMIT');
    // A parent that was known from this source is no longer known.
    resolveParents();
    return Number(rows.changes);
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

/** Marks a file of a source (or all of them) to be read again. Its rows stay until the new reading replaces them. */
export function markStale(source: string, fileKey?: string): void {
  const conn = importStore();
  if (!conn) return;
  if (fileKey === undefined) conn.prepare('UPDATE file_state SET size = -1 WHERE source = ?').run(source);
  else conn.prepare('UPDATE file_state SET size = -1 WHERE source = ? AND file_key = ?').run(source, fileKey);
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
      conn.prepare('DELETE FROM session_links WHERE source = ? AND file_key = ?').run(source, key);
    }
    conn.exec('COMMIT');
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
  return gone.length;
}

const COUNTS = ['replies', 'input', 'output', 'cacheRead', 'cacheWrite'] as const;
type Counts = Record<(typeof COUNTS)[number], number>;
interface Kept extends Counts {
  id: number;
  day: string;
  own: string;
}

const addUp = (rows: Counts[]): Counts => {
  const sum: Counts = { replies: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const row of rows) for (const key of COUNTS) sum[key] += Number(row[key]);
  return sum;
};

const groupBy = <T>(rows: T[], key: (row: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
};

const ownOf = (row: ImportRow): string => row.own ?? row.session;
/** The session before parents are resolved: a known sub-agent that names no parent is under none. */
const sessionOf = (row: ImportRow): string => (row.child && row.session === ownOf(row) ? '' : row.session);

function writer(conn: DatabaseSync, source: string, fileKey: string): (row: ImportRow) => void {
  const insert = conn.prepare(
    `INSERT OR IGNORE INTO import_rows (source, file_key, reply_key, day, agent, model, project, session, own, parent, child, replies, input_tokens, output_tokens, cache_read, cache_write)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  return (row) => {
    insert.run(source, fileKey, row.replyKey, row.day, row.agent, row.model, row.project, sessionOf(row), ownOf(row), row.session, row.child ? 1 : 0, row.replies, row.input, row.output, row.cacheRead, row.cacheWrite);
  };
}

/**
 * For a log whose totals only rise: what is already booked stays on its day, and only the growth goes on the day of this reading.
 * Totals that fell mean the log was rewritten, and it is booked again as it now stands.
 */
function bookGrowth(conn: DatabaseSync, source: string, fileKey: string, rows: ImportRow[], by: 'file' | 'session'): void {
  const before = groupBy(
    conn
      .prepare('SELECT id, day, own, replies, input_tokens AS input, output_tokens AS output, cache_read AS cacheRead, cache_write AS cacheWrite FROM import_rows WHERE source = ? AND file_key = ?')
      .all(source, fileKey) as unknown as Kept[],
    (row) => (by === 'file' ? '' : row.own),
  );
  const after = groupBy(rows, (row) => (by === 'file' ? '' : ownOf(row)));
  const insert = writer(conn, source, fileKey);
  const remove = conn.prepare('DELETE FROM import_rows WHERE id = ?');
  for (const [unit, kept] of before) if (!after.has(unit)) for (const row of kept) remove.run(row.id);
  for (const [unit, now] of after) {
    const kept = before.get(unit) ?? [];
    const total = addUp(now);
    const had = addUp(kept);
    if (!kept.length || COUNTS.some((key) => total[key] < had[key])) {
      for (const row of kept) remove.run(row.id);
      for (const row of now) insert(row);
      continue;
    }
    const latest = now[now.length - 1]!;
    // The days stay; the names follow the latest reading.
    const rename = conn.prepare(
      `UPDATE import_rows SET agent = ?, model = CASE WHEN model = 'unknown' THEN ? ELSE model END, project = ?, session = ?, own = ?, parent = ?, child = ? WHERE id = ?`,
    );
    for (const row of kept) rename.run(latest.agent, latest.model, latest.project, sessionOf(latest), ownOf(latest), latest.session, latest.child ? 1 : 0, row.id);
    const grown = addUp([total]);
    for (const key of COUNTS) grown[key] -= had[key];
    const sameDay = kept.find((row) => row.day === latest.day);
    // A log with no counts at all (sessions only) is still active on a new day.
    const activity = !sameDay && COUNTS.every((key) => total[key] === 0);
    if (!activity && COUNTS.every((key) => grown[key] === 0)) continue;
    if (!sameDay) insert({ ...latest, ...grown });
    else {
      conn
        .prepare('UPDATE import_rows SET replies = replies + ?, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cache_read = cache_read + ?, cache_write = cache_write + ? WHERE id = ?')
        .run(grown.replies, grown.input, grown.output, grown.cacheRead, grown.cacheWrite, sameDay.id);
    }
  }
}

/**
 * Replaces one file's rows. Returns false, and writes nothing, when the source is off by now. A reply the record already has (from
 * another file) is skipped, so one reply is never counted twice; one held by a file that is gone (`gone`) moves to this file.
 */
export function replaceFile(
  source: string,
  fileKey: string,
  size: number,
  mtimeMs: number,
  rows: ImportRow[],
  options: { growing?: SourceDefinition['growing']; children?: string[]; gone?: string[] } = {},
): boolean {
  const conn = importStore();
  if (!conn) return false;
  conn.exec('BEGIN IMMEDIATE');
  try {
    const on = conn.prepare('SELECT enabled FROM source_state WHERE source = ?').get(source) as { enabled: number } | undefined;
    if (!on || Number(on.enabled) !== 1) {
      conn.exec('ROLLBACK');
      return false;
    }
    if (options.growing) bookGrowth(conn, source, fileKey, rows, options.growing);
    else {
      conn.prepare('DELETE FROM import_rows WHERE source = ? AND file_key = ?').run(source, fileKey);
      if (options.gone?.length) {
        const free = conn.prepare('DELETE FROM import_rows WHERE source = ? AND reply_key = ? AND file_key IN (SELECT value FROM json_each(?))');
        const gone = JSON.stringify(options.gone);
        for (const row of rows) if (row.replyKey !== null) free.run(source, row.replyKey, gone);
      }
      const insert = writer(conn, source, fileKey);
      for (const row of rows) insert(row);
    }
    conn.prepare('DELETE FROM session_links WHERE source = ? AND file_key = ?').run(source, fileKey);
    for (const child of options.children ?? []) {
      const parent = rows[0] ? ownOf(rows[0]) : null;
      if (parent) conn.prepare('INSERT OR IGNORE INTO session_links (source, file_key, child, parent) VALUES (?,?,?,?)').run(source, fileKey, child, parent);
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
