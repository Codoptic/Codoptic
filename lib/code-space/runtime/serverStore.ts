import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  CheckpointRecord,
  ContextLedgerRecord,
  CoworkingRunRecord,
  MemoryRecord,
  MessageRecord,
  PatchRecord,
  ProjectRecord,
  ReviewCommentRecord,
  ScheduledWorkRecordType,
  SessionRecord,
  SubagentDeliverableRecordType,
  TodoRecord,
  ToolCallRecord,
  WorkGraphRecord,
} from '@/lib/code-space/domain';
import { writeFileAtomic } from './atomicWrite';

export interface CodeSpaceServerData {
  projects: ProjectRecord[];
  sessions: SessionRecord[];
  messages: MessageRecord[];
  toolCalls: ToolCallRecord[];
  patches: PatchRecord[];
  checkpoints: CheckpointRecord[];
  todos: TodoRecord[];
  reviewComments: ReviewCommentRecord[];
  memories: MemoryRecord[];
  coworkingRuns: CoworkingRunRecord[];
  workGraphs: WorkGraphRecord[];
  contextLedgerEntries: ContextLedgerRecord[];
  subagentDeliverables: SubagentDeliverableRecordType[];
  scheduledWork: ScheduledWorkRecordType[];
}

/** A fresh empty store. A shallow copy of one shared object let every store in the process write into the same arrays. */
function emptyData(): CodeSpaceServerData {
  return structuredClone(EMPTY_DATA);
}

const EMPTY_DATA: CodeSpaceServerData = {
  projects: [],
  sessions: [],
  messages: [],
  toolCalls: [],
  patches: [],
  checkpoints: [],
  todos: [],
  reviewComments: [],
  memories: [],
  coworkingRuns: [],
  workGraphs: [],
  contextLedgerEntries: [],
  subagentDeliverables: [],
  scheduledWork: [],
};

const KINDS = Object.keys(EMPTY_DATA) as Array<keyof CodeSpaceServerData>;

function isKind(value: string): value is keyof CodeSpaceServerData {
  return (KINDS as string[]).includes(value);
}

function dataPath(): string {
  if (process.env.CODE_SPACE_SERVER_STORE_PATH) return process.env.CODE_SPACE_SERVER_STORE_PATH;
  const cwd = process.cwd();
  return path.join(cwd, '.codoptic-cache', 'server-store.json');
}

/** The database sits beside the old JSON file, which keeps its name for the one-time copy. */
export function databasePathFor(jsonPath: string): string {
  return `${jsonPath.replace(/\.json$/i, '')}.sqlite`;
}

/** Records kept of each kind. Older records are dropped as new ones arrive, so the store cannot grow without end. */
export const KEPT_PER_COLLECTION = 1_000;

/** Drops all but the newest records of each kind (they are appended as they are made). True when any were dropped. */
function trim(data: CodeSpaceServerData, kept: number): boolean {
  let trimmed = false;
  for (const list of Object.values(data)) {
    if (!Array.isArray(list) || list.length <= kept) continue;
    list.splice(0, list.length - kept);
    trimmed = true;
  }
  return trimmed;
}

export type CodeSpaceStoreErrorCode = 'disk_full' | 'no_permission' | 'corrupt' | 'busy' | 'newer_schema';

/** A store failure with a code the caller can act on. The message says what happened and what to do next. */
export class CodeSpaceStoreError extends Error {
  readonly code: CodeSpaceStoreErrorCode;

  constructor(code: CodeSpaceStoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CodeSpaceStoreError';
    this.code = code;
  }
}

// SQLite result codes, as node:sqlite reports them in errcode.
const SQLITE_BUSY = 5;
const SQLITE_PERM = 3;
const SQLITE_READONLY = 8;
const SQLITE_CORRUPT = 11;
const SQLITE_FULL = 13;
const SQLITE_CANTOPEN = 14;
const SQLITE_NOTADB = 26;
const PERMISSION_ERRNO = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * Maps a disk, permission or database error to a typed store error. Anything else is returned unchanged, so a
 * mutator's own error is never reported as a store failure.
 */
export function toStoreError(error: unknown, file: string): unknown {
  if (error instanceof CodeSpaceStoreError) return error;
  const { code, errcode } = (error ?? {}) as { code?: string; errcode?: number };
  if (code === 'ENOSPC' || errcode === SQLITE_FULL) {
    return new CodeSpaceStoreError('disk_full', `The disk holding ${file} is full, so run data could not be saved. Free some disk space, then try again.`, { cause: error });
  }
  if ((code !== undefined && PERMISSION_ERRNO.has(code)) || errcode === SQLITE_PERM || errcode === SQLITE_READONLY || errcode === SQLITE_CANTOPEN) {
    return new CodeSpaceStoreError('no_permission', `Codoptic cannot read or write the run store at ${file}. Check that your user owns that folder, then restart Codoptic.`, { cause: error });
  }
  if (errcode === SQLITE_CORRUPT || errcode === SQLITE_NOTADB) {
    return new CodeSpaceStoreError('corrupt', `The run store at ${file} is damaged. Restart Codoptic to keep the damaged file aside and start a new store.`, { cause: error });
  }
  if (errcode === SQLITE_BUSY) {
    return new CodeSpaceStoreError('busy', 'The run store is busy with another Codoptic process. Wait a moment and try again.', { cause: error });
  }
  return error;
}

/**
 * The row key of each record in a list: its id, plus the occurrence number when the same id repeats. Callers do create
 * repeated ids and records with no id (the JSON file kept them all), so every record keeps a row of its own. The key is
 * JSON, not a text with a separator: a NUL inside a bound SQLite string is cut short, which made keys stop matching.
 */
function rowKeys(list: readonly unknown[]): string[] {
  const occurrences = new Map<string, number>();
  return list.map((item) => {
    const id = (item as { id?: unknown } | null)?.id;
    const base = typeof id === 'string' ? JSON.stringify(id) : 'null';
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    return `[${base},${occurrence}]`;
  });
}

// ----- Schema -----

/**
 * Forward-only migrations. MIGRATIONS[n] takes the schema from version n to n + 1, and the schema version is
 * PRAGMA user_version. Add a step to the end; never edit one that has shipped.
 */
const MIGRATIONS: ReadonlyArray<(db: DatabaseSync) => void> = [
  (db) => {
    db.exec(`
      CREATE TABLE records (
        kind TEXT NOT NULL,
        id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (kind, id)
      ) WITHOUT ROWID;
      CREATE INDEX records_by_kind_seq ON records (kind, seq);
    `);
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Connection settings. WAL lets readers run during a write; the busy timeout makes a second writer wait instead of failing. */
// The wait comes first: changing the journal mode needs the lock too, and another process may be opening the store right now.
const CONNECTION_PRAGMAS = 'PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;';

function openFile(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(CONNECTION_PRAGMAS);
    const check = db.prepare('PRAGMA quick_check(1)').get() as { quick_check?: string } | undefined;
    if (check?.quick_check !== 'ok') throw Object.assign(new Error('quick_check failed'), { errcode: SQLITE_CORRUPT });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Keeps a damaged database and its journal under a new name. They are renamed, never written again. */
function setAside(dbPath: string): string {
  const aside = `${dbPath}.corrupt-${Date.now()}`;
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(`${dbPath}${suffix}`)) renameSync(`${dbPath}${suffix}`, `${aside}${suffix}`);
  }
  return aside;
}

/** Reads the old JSON file: the main file, or its previous generation when the main one does not parse. Null when there is no old file. */
function readLegacySync(jsonPath: string): { data: CodeSpaceServerData; source: 'main' | 'previous' } | null {
  for (const [file, source] of [
    [jsonPath, 'main'],
    [`${jsonPath}.prev`, 'previous'],
  ] as const) {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        if (source === 'main') return null;
        continue;
      }
      throw error;
    }
    try {
      return { data: { ...emptyData(), ...(JSON.parse(raw) as Partial<CodeSpaceServerData>) }, source };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw new CodeSpaceStoreError('corrupt', `The old run store file ${jsonPath} cannot be read, and it has no good previous copy.`);
}

/** Raised when the one-time copy from the old JSON file fails. The old file then stays in use. */
class LegacyCopyFailed extends Error {
  constructor(readonly reason: unknown) {
    super('The old run store could not be copied.', { cause: reason });
    this.name = 'LegacyCopyFailed';
  }
}

function copyLegacyRows(db: DatabaseSync, data: CodeSpaceServerData, kept: number): number {
  trim(data, kept);
  const insert = db.prepare('INSERT INTO records (kind, id, seq, data) VALUES (?, ?, ?, ?)');
  let seq = 0;
  for (const kind of KINDS) {
    const list = data[kind] as unknown[];
    const keys = rowKeys(list);
    list.forEach((item, index) => insert.run(kind, keys[index]!, ++seq, JSON.stringify(item)));
  }
  return seq;
}

/**
 * Brings the database to the current schema in one transaction. On a fresh database the old JSON file is copied
 * in the same transaction, so a failed copy leaves the database empty and the old file untouched.
 */
function migrate(db: DatabaseSync, jsonPath: string, kept: number): { copiedRecords: number | null } {
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    if (version > SCHEMA_VERSION) {
      throw new CodeSpaceStoreError('newer_schema', `The run store was written by a newer Codoptic (schema ${version}). Update Codoptic to open it.`);
    }
    for (let next = version; next < SCHEMA_VERSION; next += 1) MIGRATIONS[next]!(db);
    let copiedRecords: number | null = null;
    if (version === 0) {
      try {
        const legacy = readLegacySync(jsonPath);
        if (legacy) copiedRecords = copyLegacyRows(db, legacy.data, kept);
      } catch (error) {
        throw new LegacyCopyFailed(error);
      }
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
    return { copiedRecords };
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // No transaction was open.
    }
    throw error;
  }
}

// ----- Reads and writes -----

interface LoadedRows {
  data: CodeSpaceServerData;
  /** The stored JSON of every row, per kind, so a write can tell which rows changed. */
  rows: Map<keyof CodeSpaceServerData, Map<string, { seq: number; json: string }>>;
  maxSeq: number;
}

function loadAll(db: DatabaseSync): LoadedRows {
  const data = emptyData();
  const rows = new Map<keyof CodeSpaceServerData, Map<string, { seq: number; json: string }>>(KINDS.map((kind) => [kind, new Map()]));
  let maxSeq = 0;
  const found = db.prepare('SELECT kind, id, seq, data FROM records ORDER BY seq').all() as Array<{ kind: string; id: string; seq: number; data: string }>;
  for (const row of found) {
    maxSeq = Math.max(maxSeq, Number(row.seq));
    // A kind this build does not know was written by a newer build. It is left in place.
    if (!isKind(row.kind)) continue;
    let item: unknown;
    try {
      item = JSON.parse(row.data);
    } catch {
      throw new CodeSpaceStoreError('corrupt', `A ${row.kind} record in the run store is damaged. Restart Codoptic to keep the damaged file aside.`);
    }
    (data[row.kind] as unknown[]).push(item);
    rows.get(row.kind)!.set(row.id, { seq: Number(row.seq), json: row.data });
  }
  return { data, rows, maxSeq };
}

/**
 * Writes only what changed: new records are inserted, changed records updated, and records the mutator removed
 * (including those trimmed away) deleted. An existing record keeps its place in the order it was first saved.
 */
function writeChanges(db: DatabaseSync, data: CodeSpaceServerData, loaded: LoadedRows): void {
  const insert = db.prepare('INSERT INTO records (kind, id, seq, data) VALUES (?, ?, ?, ?)');
  const update = db.prepare('UPDATE records SET data = ? WHERE kind = ? AND id = ?');
  const remove = db.prepare('DELETE FROM records WHERE kind = ? AND id = ?');
  let nextSeq = loaded.maxSeq + 1;
  for (const kind of KINDS) {
    const before = loaded.rows.get(kind)!;
    const list = data[kind] as unknown[];
    const keys = rowKeys(list);
    const seen = new Set<string>(keys);
    list.forEach((item, index) => {
      const key = keys[index]!;
      const json = JSON.stringify(item);
      const old = before.get(key);
      if (!old) insert.run(kind, key, nextSeq++, json);
      else if (old.json !== json) update.run(json, kind, key);
    });
    for (const key of before.keys()) {
      if (!seen.has(key)) remove.run(kind, key);
    }
  }
}

export interface CodeSpaceStoreStatus {
  /** sqlite is the store. legacy-json means the copy from the old file failed, so the old file is still in use. */
  backend: 'sqlite' | 'legacy-json';
  databasePath: string;
  legacyPath: string;
  /** One or two sentences for the person, when something happened at open (a copy, a set-aside, or a failed copy). */
  notice: string | null;
}

/**
 * The run store, kept in a SQLite database. Callers use read, update and upsert as before. Each update runs in one
 * transaction that takes the write lock first, so two Codoptic processes cannot interleave.
 */
export class JsonCodeSpaceStore {
  private writeQueue: Promise<unknown> = Promise.resolve();
  private db: DatabaseSync | null = null;
  private legacy: LegacyJsonCodeSpaceStore | null = null;
  private notice: string | null = null;

  constructor(private readonly filePath = dataPath(), private readonly kept = KEPT_PER_COLLECTION) {}

  get databasePath(): string {
    return databasePathFor(this.filePath);
  }

  /** Opens the database on first use: creates it, sets aside a damaged one, and copies the old JSON file in once. */
  private ensureOpen(): void {
    if (this.db || this.legacy) return;
    const dbPath = this.databasePath;
    try {
      mkdirSync(path.dirname(dbPath), { recursive: true });
      const notices: string[] = [];
      let db: DatabaseSync;
      try {
        db = openFile(dbPath);
      } catch (error) {
        const typed = toStoreError(error, dbPath);
        if (!(typed instanceof CodeSpaceStoreError && typed.code === 'corrupt')) throw typed;
        const aside = setAside(dbPath);
        notices.push(`The run store was damaged, so it was kept as ${aside} and a new store was started.`);
        db = openFile(dbPath);
      }
      try {
        const { copiedRecords } = migrate(db, this.filePath, this.kept);
        if (copiedRecords !== null) {
          const renamed = this.retireLegacyFile();
          notices.push(
            renamed
              ? `Copied ${copiedRecords} run records from the old file into the new store. The old file was kept as ${renamed}.`
              : `Copied ${copiedRecords} run records from the old file into the new store. The old file could not be renamed, so it was left in place and will not be read again.`,
          );
        }
      } catch (error) {
        db.close();
        if (error instanceof LegacyCopyFailed) {
          const reason = error.reason instanceof Error ? error.reason.message : String(error.reason);
          this.legacy = new LegacyJsonCodeSpaceStore(this.filePath, this.kept);
          this.notice = `The old run file ${this.filePath} is still in use, because its data could not be copied into the new store: ${reason} Fix the file or its folder, then restart Codoptic to try again.`;
          console.warn(this.notice);
          return;
        }
        throw toStoreError(error, dbPath);
      }
      this.db = db;
      this.notice = notices.length > 0 ? notices.join(' ') : null;
    } catch (error) {
      throw toStoreError(error, dbPath);
    }
  }

  /** Renames the old JSON file after a successful copy. Its generations and backup are left as they are. */
  private retireLegacyFile(): string | null {
    const renamed = `${this.filePath}.migrated-${Date.now()}`;
    try {
      renameSync(this.filePath, renamed);
      return renamed;
    } catch {
      return null;
    }
  }

  status(): CodeSpaceStoreStatus {
    this.ensureOpen();
    return {
      backend: this.legacy ? 'legacy-json' : 'sqlite',
      databasePath: this.databasePath,
      legacyPath: this.filePath,
      notice: this.notice,
    };
  }

  async read(): Promise<CodeSpaceServerData> {
    this.ensureOpen();
    if (this.legacy) return this.legacy.read();
    try {
      return loadAll(this.db!).data;
    } catch (error) {
      throw toStoreError(error, this.databasePath);
    }
  }

  /**
   * Each write is applied to the store as it stands, in one transaction. A failed mutator rejects only its own update,
   * rolls that transaction back, and the queue continues (audit F3).
   */
  async update(mutator: (data: CodeSpaceServerData) => void): Promise<CodeSpaceServerData> {
    const run = this.writeQueue.then(() => this.applyUpdate(mutator));
    this.writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async applyUpdate(mutator: (data: CodeSpaceServerData) => void): Promise<CodeSpaceServerData> {
    this.ensureOpen();
    if (this.legacy) return this.legacy.update(mutator);
    const db = this.db!;
    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      throw toStoreError(error, this.databasePath);
    }
    try {
      const loaded = loadAll(db);
      mutator(loaded.data);
      trim(loaded.data, this.kept);
      writeChanges(db, loaded.data, loaded);
      db.exec('COMMIT');
      return loaded.data;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The failure happened before the transaction opened, or it already rolled back.
      }
      throw toStoreError(error, this.databasePath);
    }
  }

  async upsert<K extends keyof CodeSpaceServerData>(collection: K, item: CodeSpaceServerData[K][number] & { id: string }): Promise<void> {
    await this.update((data) => {
      const list = data[collection] as Array<typeof item>;
      const index = list.findIndex((entry) => entry.id === item.id);
      if (index >= 0) list[index] = item;
      else list.push(item);
    });
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

/**
 * The previous whole-file JSON store. It is used only when the one-time copy into the database fails, so the old file
 * stays in use. It is also the reference for the JSON file's generations and caps.
 */
export class LegacyJsonCodeSpaceStore {
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath = dataPath(), private readonly kept = KEPT_PER_COLLECTION) {}

  /**
   * A store file that does not parse is kept aside on the next write, and the previous good generation is read
   * instead, so one bad write does not take every run with it (audit F5). Neither generation readable is an error.
   */
  async read(): Promise<CodeSpaceServerData> {
    return (await this.readWithSource()).data;
  }

  private async readWithSource(): Promise<{ data: CodeSpaceServerData; source: 'main' | 'previous' | 'empty' }> {
    try {
      return { data: await this.parseFile(this.filePath), source: 'main' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { data: emptyData(), source: 'empty' };
      if (!(error instanceof SyntaxError)) throw error;
    }
    try {
      return { data: await this.parseFile(this.previousPath), source: 'previous' };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) {
        throw new Error(`Code-space store is unreadable: ${this.filePath} is corrupt and no good previous generation exists.`);
      }
      throw error;
    }
  }

  private async parseFile(file: string): Promise<CodeSpaceServerData> {
    const raw = await fs.readFile(file, 'utf8');
    return { ...emptyData(), ...(JSON.parse(raw) as Partial<CodeSpaceServerData>) };
  }

  private get previousPath(): string {
    return `${this.filePath}.prev`;
  }

  private async keepUntrimmed(): Promise<void> {
    const backup = `${this.filePath.replace(/\.json$/, '')}.backup.json`;
    await fs.copyFile(this.filePath, backup, fs.constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  }

  private async keepPrevious(): Promise<void> {
    const staged = `${this.previousPath}.${process.pid}`;
    try {
      await fs.rm(staged, { force: true });
      await fs.link(this.filePath, staged);
      await fs.rename(staged, this.previousPath);
    } catch {
      // A filesystem without hard links.
      await fs.copyFile(this.filePath, this.previousPath);
    }
  }

  /**
   * Each write is applied to the store as it stands, and a failed mutator rejects only its own update: the queue
   * continues (audit F3). Before a write, the last good file is kept as the previous generation; a corrupt file is
   * kept aside as `<file>.corrupt-<time>` rather than overwritten.
   */
  async update(mutator: (data: CodeSpaceServerData) => void): Promise<CodeSpaceServerData> {
    const run = this.writeQueue.then(async () => {
      const { data, source } = await this.readWithSource();
      mutator(data);
      // The file as it stood before anything was ever dropped from it is kept once.
      if (trim(data, this.kept) && source === 'main') await this.keepUntrimmed();
      // The last good file becomes the previous generation by a second name for it: the write below replaces the main
      // path with a new file, so nothing is copied.
      if (source === 'main') await this.keepPrevious();
      if (source === 'previous') await fs.rename(this.filePath, `${this.filePath}.corrupt-${Date.now()}`).catch(() => undefined);
      // Compact, and returned from what was written: this file reaches megabytes and is rewritten many times a run.
      const written = JSON.stringify(data);
      await writeFileAtomic(this.filePath, written);
      return JSON.parse(written) as CodeSpaceServerData;
    });
    this.writeQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  async upsert<K extends keyof CodeSpaceServerData>(collection: K, item: CodeSpaceServerData[K][number] & { id: string }): Promise<void> {
    await this.update((data) => {
      const list = data[collection] as Array<typeof item>;
      const index = list.findIndex((entry) => entry.id === item.id);
      if (index >= 0) list[index] = item;
      else list.push(item);
    });
  }
}

const globalStore = globalThis as typeof globalThis & { __codeSpaceServerStore?: JsonCodeSpaceStore };

export function getCodeSpaceStore(): JsonCodeSpaceStore {
  globalStore.__codeSpaceServerStore ??= new JsonCodeSpaceStore();
  return globalStore.__codeSpaceServerStore;
}
