import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importReport } from '../import/api';
import { scanNow } from '../import/scan';
import { resetImportStoreForTests, sourceMeta, turnOn } from '../import/store';
import { storedTime } from '../import/sources';
import { resetUsageForTests } from '../ledger';

/**
 * The OpenCode and Antigravity databases, read in place. Each fixture is a small database built in a temporary home, so nothing
 * here touches the person's own folders. Marker strings stand in for message text, secrets and raw ids; none may reach the record.
 */

const setup = {
  state: process.env.CODOPTIC_STATE_DIR,
  home: process.env.CODOPTIC_IMPORT_HOME,
};
let root: string;
let home: string;
const TEXT_MARKER = 'MESSAGE-TEXT-MARKER-DO-NOT-STORE';
const SECRET_MARKER = 'SECRET-TOKEN-MARKER-DO-NOT-STORE';
const RAW_ID_MARKER = 'raw-opencode-session-id';

const sha = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex');
const agentOf = (report: ReturnType<typeof importReport>, agent: string) => report.agents.find((item) => item.agent === agent);

function openCodeDb(file: string, options: { cacheWriteColumn?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY, project_id TEXT, directory TEXT, title TEXT, model TEXT, cost REAL,
      tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_read INTEGER,
      ${options.cacheWriteColumn === false ? '' : 'tokens_cache_write INTEGER,'}
      time_created INTEGER, time_updated INTEGER
    );
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, data TEXT);
    CREATE TABLE credential (id TEXT, value TEXT);
    CREATE TABLE account (id TEXT, access_token TEXT);
  `);
  db.prepare("INSERT INTO session_message VALUES ('m1', 's1', 'user', ?)").run(JSON.stringify({ text: TEXT_MARKER }));
  db.prepare("INSERT INTO credential VALUES ('c1', ?)").run(SECRET_MARKER);
  db.prepare("INSERT INTO account VALUES ('a1', ?)").run(SECRET_MARKER);
  return db;
}

function addOpenCodeSession(db: DatabaseSync, row: { id: string; directory: string; model: string; updated: number; input: number; output: number; cacheRead: number; cacheWrite?: number }) {
  db.prepare(
    `INSERT INTO session_v2 (id, directory, model, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(row.id, row.directory, row.model, row.input, row.output, row.cacheRead, row.cacheWrite ?? 0, row.updated, row.updated);
}

function antigravityDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
      last_modified_time TEXT, workspace_uris TEXT, raw_summary BLOB
    );
  `);
  return db;
}

function addConversation(db: DatabaseSync, id: string, when: string, workspace: string) {
  db.prepare('INSERT INTO conversation_summaries (conversation_id, title, preview, step_count, last_modified_time, workspace_uris, raw_summary) VALUES (?, ?, ?, 3, ?, ?, ?)')
    .run(id, TEXT_MARKER, TEXT_MARKER, when, workspace, Buffer.from(SECRET_MARKER));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'import-databases-'));
  home = path.join(root, 'home');
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
  process.env.CODOPTIC_IMPORT_HOME = home;
  resetUsageForTests();
  resetImportStoreForTests();
  await mkdir(path.join(home, '.local', 'share', 'opencode'), { recursive: true });
  await mkdir(path.join(home, '.gemini', 'antigravity'), { recursive: true });
  await mkdir(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
});

afterEach(async () => {
  resetImportStoreForTests();
  resetUsageForTests();
  await rm(root, { recursive: true, force: true });
  if (setup.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = setup.state;
  if (setup.home === undefined) delete process.env.CODOPTIC_IMPORT_HOME;
  else process.env.CODOPTIC_IMPORT_HOME = setup.home;
});

describe('OpenCode database', () => {
  const dbPath = () => path.join(home, '.local', 'share', 'opencode', 'opencode.db');

  it('counts per-session tokens, adding cache reads and writes to input, and skips a session with no counts', async () => {
    const db = openCodeDb(dbPath());
    const now = Date.now();
    addOpenCodeSession(db, { id: 'sess-oc-1', directory: '/Users/x/Projects/Shop', model: JSON.stringify({ id: 'claude-haiku-5-5', providerID: 'anthropic', variant: 'high' }), updated: now, input: 10, output: 20, cacheRead: 100, cacheWrite: 5 });
    addOpenCodeSession(db, { id: 'sess-oc-2', directory: '/Users/x/Projects/Shop', model: 'fr-code', updated: now, input: 0, output: 0, cacheRead: 0 });
    addOpenCodeSession(db, { id: RAW_ID_MARKER, directory: '/Users/x/Projects/Api', model: JSON.stringify({ id: 'gpt-6-luna', providerID: 'openai' }), updated: now - 86_400_000, input: 7, output: 3, cacheRead: 0 });
    db.close();
    turnOn('opencode', Date.now());

    const [outcome] = await scanNow(['opencode']);
    expect(outcome).toMatchObject({ filesRead: 1, filesFailed: 0, rowsAdded: 2 });
    const opencode = agentOf(importReport(7), 'opencode');
    expect(opencode).toMatchObject({ measure: 'tokens', replies: 0, input: 122, output: 23, tokens: 145, cacheRead: 100, cacheWrite: 5, sessions: 2 });
    expect(opencode?.models.map((item) => item.model).sort()).toEqual(['claude-haiku-5-5', 'gpt-6-luna']);
    const projects = [...(opencode?.projects ?? [])].sort((a, b) => a.project.localeCompare(b.project));
    expect(projects).toEqual([{ project: 'Api', tokens: 10, sessions: 1 }, { project: 'Shop', tokens: 135, sessions: 1 }]);
  });

  it('never changes the database file, and keeps no message text, secrets or raw session ids', async () => {
    const db = openCodeDb(dbPath());
    addOpenCodeSession(db, { id: RAW_ID_MARKER, directory: '/Users/x/Projects/Shop', model: JSON.stringify({ id: 'claude-haiku-5-5' }), updated: Date.now(), input: 4, output: 2, cacheRead: 0 });
    db.close();
    const before = await sha(dbPath());
    turnOn('opencode', Date.now());
    await scanNow(['opencode']);
    expect(await sha(dbPath())).toBe(before);
    const reopened = new DatabaseSync(dbPath(), { readOnly: true });
    expect(reopened.prepare('PRAGMA journal_mode').get()).toMatchObject({ journal_mode: 'wal' });
    reopened.close();
    const record = (await readFile(path.join(root, 'state', 'usage-sources.sqlite'))).toString('latin1');
    for (const marker of [TEXT_MARKER, SECRET_MARKER, RAW_ID_MARKER, '/Users/x']) expect(record).not.toContain(marker);
  });

  it('sees a session written after the last scan through the write-ahead file, without the main file changing', async () => {
    const writer = openCodeDb(dbPath());
    addOpenCodeSession(writer, { id: 'sess-a', directory: '/Users/x/Projects/Shop', model: 'fr-code', updated: Date.now(), input: 5, output: 5, cacheRead: 0 });
    turnOn('opencode', Date.now());
    await scanNow(['opencode']);
    expect(agentOf(importReport(7), 'opencode')).toMatchObject({ tokens: 10 });
    addOpenCodeSession(writer, { id: 'sess-b', directory: '/Users/x/Projects/Shop', model: 'fr-code', updated: Date.now(), input: 1, output: 1, cacheRead: 0 });
    const second = await scanNow(['opencode']);
    writer.close();
    expect(second[0]).toMatchObject({ filesRead: 1, filesCached: 0 });
    expect(agentOf(importReport(7), 'opencode')).toMatchObject({ tokens: 12, sessions: 2 });
  });

  it('refuses a database that lacks a column it reads: the file is counted as failed and its rows are not kept', async () => {
    const db = openCodeDb(dbPath(), { cacheWriteColumn: false });
    db.prepare('INSERT INTO session_v2 (id, directory, model, tokens_input, tokens_output, tokens_cache_read, time_created, time_updated) VALUES (?, ?, ?, 3, 1, 0, ?, ?)')
      .run('sess-x', '/Users/x/Projects/Shop', 'fr-code', Date.now(), Date.now());
    db.close();
    turnOn('opencode', Date.now());
    const [outcome] = await scanNow(['opencode']);
    expect(outcome).toMatchObject({ filesRead: 0, filesFailed: 1, rowsAdded: 0 });
    expect(agentOf(importReport(7), 'opencode')).toMatchObject({ tokens: 0, sessions: 0, projects: [] });
    expect(sourceMeta('opencode').lastError).toContain('could not be read');
  });

  it('refuses a database that is a symbolic link, so the read cannot be sent elsewhere', async () => {
    const real = path.join(root, 'elsewhere.db');
    openCodeDb(real).close();
    await symlink(real, dbPath());
    turnOn('opencode', Date.now());
    expect(await scanNow(['opencode'])).toEqual([expect.objectContaining({ filesRead: 0, filesCached: 0 })]);
  });
});

describe('Antigravity conversation summaries', () => {
  const app = () => path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db');
  const cli = () => path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db');

  it('counts conversations as sessions only, on the day each last changed, from both databases', async () => {
    const today = new Date();
    const yesterday = new Date(Date.now() - 86_400_000);
    const iso = (at: Date) => `${at.toISOString().slice(0, 19).replace('T', ' ')}.548963+00:00`;
    const appDb = antigravityDb(app());
    addConversation(appDb, 'conv-1', iso(today), JSON.stringify(['file:///Users/x/Projects/Portal%20Site']));
    addConversation(appDb, 'conv-2', '0001-01-01 00:00:00+00:00', JSON.stringify(['file:///Users/x/Projects/Shop']));
    addConversation(appDb, 'conv-3', iso(yesterday), 'file:///Users/x/Projects/Shop');
    appDb.close();
    const cliDb = antigravityDb(cli());
    addConversation(cliDb, 'conv-4', iso(today), 'file:///Users/x/Projects/Api/');
    cliDb.close();
    turnOn('antigravity', Date.now());

    const outcomes = await scanNow(['antigravity']);
    expect(outcomes[0]).toMatchObject({ filesRead: 2, filesFailed: 0, rowsAdded: 3 });
    const antigravity = agentOf(importReport(7), 'antigravity');
    expect(antigravity).toMatchObject({ measure: 'activity', tokens: 0, input: 0, output: 0, replies: 0, sessions: 3, activeDays: 2 });
    const projects = [...(antigravity?.projects ?? [])].sort((a, b) => a.project.localeCompare(b.project));
    expect(projects).toEqual([{ project: 'Api', tokens: 0, sessions: 1 }, { project: 'Portal Site', tokens: 0, sessions: 1 }, { project: 'Shop', tokens: 0, sessions: 1 }]);
  });

  it('keeps no titles, previews, summaries or raw ids, and never changes the databases', async () => {
    const db = antigravityDb(app());
    addConversation(db, RAW_ID_MARKER, '2026-12-07 01:28:41.548963+00:00', 'file:///Users/x/Projects/Shop');
    db.close();
    const before = await sha(app());
    turnOn('antigravity', Date.now());
    await scanNow(['antigravity']);
    expect(await sha(app())).toBe(before);
    const record = (await readFile(path.join(root, 'state', 'usage-sources.sqlite'))).toString('latin1');
    for (const marker of [TEXT_MARKER, SECRET_MARKER, RAW_ID_MARKER, '/Users/x']) expect(record).not.toContain(marker);
  });

  it('finds nothing when neither database exists, and reads nothing from the other folders beside them', async () => {
    await writeFile(path.join(home, '.gemini', 'settings.json'), '{"note":"' + SECRET_MARKER + '"}');
    turnOn('antigravity', Date.now());
    expect(await scanNow(['antigravity'])).toEqual([expect.objectContaining({ filesRead: 0, filesCached: 0, rowsAdded: 0 })]);
    expect(importReport(7).totals.sessions).toBe(0);
  });
});

describe('time stored as text', () => {
  it('reads a stored time with a fraction and an offset, and treats the year-0001 placeholder as no time', () => {
    expect(storedTime('2026-12-07 01:28:41.548963+00:00')).toBe(Date.parse('2026-12-07T01:28:41.548Z'));
    expect(storedTime('2026-12-07T01:28:41Z')).toBe(Date.parse('2026-12-07T01:28:41Z'));
    expect(storedTime('0001-01-01 00:00:00+00:00')).toBeNull();
    expect(storedTime('not a time')).toBeNull();
    expect(storedTime(null)).toBeNull();
  });
});
