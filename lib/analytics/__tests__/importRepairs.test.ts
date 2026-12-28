// @vitest-environment node
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usageView } from '../api';
import { budgetUse, saveBudgetSettings } from '../budgets';
import { importReport } from '../import/api';
import { scanNow } from '../import/scan';
import { hashName, sourceById } from '../import/sources';
import { importStore, noteOwnSession, resetImportStoreForTests, turnOff, turnOn } from '../import/store';
import { dayOffset, recordUsage, resetUsageForTests, today, usageReport } from '../ledger';

/** Fixture stores in a temporary home. Nothing here reads the person's own folders. */

const setup = { state: process.env.CODOPTIC_STATE_DIR, home: process.env.CODOPTIC_IMPORT_HOME };
let root: string;
let home: string;

const noon = (daysAgo: number): number => {
  const [y, m, d] = dayOffset(today(), -daysAgo).split('-').map(Number);
  return new Date(y!, m! - 1, d!, 12).getTime();
};
const chars = (length: number) => 'x'.repeat(length);
const slug = (value: string) => value.replace(/[^a-zA-Z0-9]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');

const grokDir = (id: string) => path.join(home, '.grok', 'agent-host-daemon', 'sessions', id);

async function grokSession(id: string, messages: unknown[], options: { at?: number; workspace?: string; children?: string[] } = {}) {
  const dir = grokDir(id);
  await mkdir(dir, { recursive: true });
  const rootBlob = 'ab'.repeat(32);
  await writeFile(
    path.join(dir, 'meta.json'),
    JSON.stringify({ sessionId: id, updatedAtMs: options.at ?? Date.now(), workspacePaths: [options.workspace ?? '/Users/x/Projects/Shop'], ...(options.children ? { latestRootBlobIdHex: rootBlob } : {}) }),
  );
  await rm(path.join(dir, 'session.sqlite'), { force: true });
  const db = new DatabaseSync(path.join(dir, 'session.sqlite'));
  db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)');
  const insert = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
  messages.forEach((message, index) => insert.run(`agentKv:blob:${String(index).padStart(6, '0')}`, Buffer.from(JSON.stringify(message))));
  if (options.children) insert.run(`agentKv:blob:${rootBlob}`, conversationState(options.children));
  db.close();
}

/** The protobuf a Grok Build session keeps as its root: field 30 maps a tool call to a sub-agent run, whose field 2 is its id. */
function conversationState(children: string[]): Buffer {
  const varint = (value: number): number[] => (value < 128 ? [value] : [(value & 127) | 128, ...varint(value >>> 7)]);
  const field = (number: number, data: Buffer) => Buffer.concat([Buffer.from([...varint(number * 8 + 2), ...varint(data.length)]), data]);
  return Buffer.concat([
    field(1, Buffer.alloc(200, 7)),
    ...children.map((child, i) => field(30, Buffer.concat([field(1, Buffer.from(`tool-${i}`)), field(2, Buffer.concat([field(1, Buffer.from(`tool-${i}`)), field(2, Buffer.from(child))]))]))),
  ]);
}

const said = (read: number, written: number) => [
  { role: 'user', content: chars(read) },
  { role: 'assistant', content: [{ type: 'text', text: chars(written) }] },
];

async function cursorFile(folder: string, conversation: string, read: number, written: number, options: { sub?: string; at?: number } = {}): Promise<string> {
  const dir = path.join(home, '.cursor', 'projects', folder, 'agent-transcripts', conversation, ...(options.sub ? ['subagents'] : []));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${options.sub ?? conversation}.jsonl`);
  await writeFile(file, [{ role: 'user', message: { content: [{ type: 'text', text: chars(read) }] } }, { role: 'assistant', message: { content: [{ type: 'text', text: chars(written) }] } }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  if (options.at !== undefined) await utimes(file, options.at / 1000, options.at / 1000);
  return file;
}

async function claudeFile(name: string, replies: Array<[string, number]>): Promise<string> {
  const dir = path.join(home, '.claude', 'projects', 'p');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${name}.jsonl`);
  await writeFile(file, replies.map(([id, output]) => JSON.stringify({ type: 'assistant', timestamp: new Date(noon(0)).toISOString(), sessionId: 's', cwd: '/w/Shop', message: { id, model: 'm', usage: { input_tokens: 0, output_tokens: output } } })).join('\n') + '\n');
  return file;
}

const agent = (id: string, days = 30) => importReport(days).agents.find((item) => item.agent === id)!;
const daysOf = (id: 'cursor' | 'grok') => Object.fromEntries(importReport(30).days.filter((d) => d.byAgent[id]).map((d) => [d.day, d.byAgent[id]!.tokens]));
const on = (...ids: string[]) => ids.forEach((id) => turnOn(id, Date.now()));

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'import-repairs-')));
  home = path.join(root, 'home');
  await mkdir(home, { recursive: true });
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
  process.env.CODOPTIC_IMPORT_HOME = home;
  resetUsageForTests();
  resetImportStoreForTests();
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

describe('1: a large Grok Build database is read in pieces', () => {
  it('lets the event loop run many times during one parse, and counts every message once', async () => {
    const messages = Array.from({ length: 240 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: chars(64 * 1024) }));
    await grokSession('big', messages);
    const grok = sourceById('grok')!;
    const [file] = await grok.find(home);
    let turn = 0;
    let running = true;
    const tick = () => {
      turn++;
      if (running) setImmediate(tick);
    };
    setImmediate(tick);
    // Which turn of the event loop each query ran in: queries in the same turn block the loop together.
    const queried = new Set<number>();
    const real = StatementSync.prototype.all;
    const spy = vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args: unknown[]) {
      queried.add(turn);
      return real.apply(this, args as never);
    });
    const { rows } = await grok.parse(file!, home);
    running = false;
    spy.mockRestore();
    // 15 MB of messages: at least one turn of the loop for every 2 MB.
    expect(queried.size).toBeGreaterThanOrEqual(7);
    expect(rows).toMatchObject([{ input: (120 * 64 * 1024) / 4, output: (120 * 64 * 1024) / 4, replies: 120 }]);
  });
});

describe('2: the estimated share is a share of tokens', () => {
  it('weighs estimated rows by their tokens, not by how many replies they are', async () => {
    const reply = { at: noon(0), kind: 'chat' as const, agent: 'codoptic' as const, provider: 'p', model: 'm' };
    recordUsage({ ...reply, inputTokens: 5, outputTokens: 5, estimated: true });
    recordUsage({ ...reply, inputTokens: 500_000, outputTokens: 500_000 });
    expect(usageReport({ days: 7 }).totals.estimatedShare).toBeCloseTo(10 / 1_000_010, 9);
    await cursorFile('Users-x-Shop', 'c', 4, 0);
    on('cursor');
    await scanNow(['cursor']);
    const totals = usageView({ days: 7 }).totals;
    expect(totals.tokens).toBe(1_000_011);
    expect(totals.estimatedTokens).toBe(11);
    expect(totals.estimatedShare).toBeCloseTo(11 / 1_000_011, 9);
  });

  it('keeps the estimated tokens of each day and agent, for figures over other ranges', async () => {
    recordUsage({ at: noon(3), kind: 'chat', agent: 'codoptic', provider: 'p', model: 'm', inputTokens: 7, outputTokens: 0, estimated: true });
    recordUsage({ at: noon(0), kind: 'chat', agent: 'codoptic', provider: 'p', model: 'm', inputTokens: 9, outputTokens: 0 });
    await cursorFile('Users-x-Shop', 'c', 40, 0, { at: noon(1) });
    on('cursor');
    await scanNow(['cursor']);
    const report = usageView({ days: 7 });
    expect(report.days.slice(-4).map((d) => d.estimatedTokens ?? 0)).toEqual([7, 0, 10, 0]);
    expect(report.agents.find((a) => a.agent === 'cursor')?.estimatedTokens).toBe(10);
    expect(report.agents.find((a) => a.agent === 'codoptic')?.estimatedTokens).toBe(7);
    expect(importReport(7).ledger.estimatedTokens).toBe(7);
  });

  it('tells a limit how much of its use is estimated', () => {
    const reply = { at: noon(0), kind: 'chat' as const, agent: 'codoptic' as const, provider: 'p', model: 'm' };
    recordUsage({ ...reply, inputTokens: 5, outputTokens: 5, estimated: true });
    recordUsage({ ...reply, inputTokens: 20, outputTokens: 0 });
    saveBudgetSettings({ on: true, standard: { day: 100 }, models: {}, agents: {} });
    expect(budgetUse().find((use) => use.of === 'm')).toMatchObject({ used: 30, estimated: 10 });
  });
});

describe('3: a project has one name', () => {
  const names = () => agent('cursor').projects.map((p) => p.project);

  it('gives the real folder name, hyphens included, for a folder that is on disk', async () => {
    const real = path.join(root, 'Work.Space', 'projects', 'my-shop.app');
    await mkdir(real, { recursive: true });
    await cursorFile(slug(real), 'c', 4, 4);
    on('cursor');
    await scanNow(['cursor']);
    expect(names()).toEqual(['my-shop.app']);
  });

  it('keeps the encoded name when two folders could be the one', async () => {
    await mkdir(path.join(root, 'amb', 'x-y'), { recursive: true });
    await mkdir(path.join(root, 'amb', 'x', 'y'), { recursive: true });
    const encoded = slug(path.join(root, 'amb', 'x-y'));
    await cursorFile(encoded, 'c', 4, 4);
    on('cursor');
    await scanNow(['cursor']);
    expect(names()).toEqual([encoded]);
  });

  it('keeps the encoded name when the folder is not on this Mac', async () => {
    await cursorFile('Users-nobody-Downloads-projects-Gone', 'c', 4, 4);
    on('cursor');
    await scanNow(['cursor']);
    expect(names()).toEqual(['Downloads-projects-Gone']);
  });
});

describe('4 and 8: sessions are counted by parent, and de-duplicated by their own id', () => {
  const sessions = () => importReport(30).totals.sessions;
  const tokens = () => importReport(30).totals.tokens;

  it('counts a Grok Build sub-agent under the parent its Cursor file names', async () => {
    await grokSession('parent', said(40, 40));
    await grokSession('child', said(40, 40));
    await cursorFile('Users-x-Shop', 'parent', 40, 40);
    await cursorFile('Users-x-Shop', 'parent', 40, 40, { sub: 'child' });
    on('grok', 'cursor');
    await scanNow(['grok', 'cursor']);
    expect(sessions()).toBe(1);
    expect(agent('grok').sessions).toBe(1);
    expect(agent('cursor').sessions).toBe(0);
    expect(tokens()).toBe(40);
    turnOff('cursor');
    expect(sessions()).toBe(2);
  });

  it('keeps a Cursor sub-agent that Grok Build does not hold, though it holds the parent', async () => {
    await grokSession('parent', said(40, 40));
    await cursorFile('Users-x-Shop', 'parent', 40, 40);
    await cursorFile('Users-x-Shop', 'parent', 80, 80, { sub: 'only-cursor' });
    on('grok', 'cursor');
    await scanNow(['grok', 'cursor']);
    expect(agent('cursor')).toMatchObject({ tokens: 40, sessions: 0 });
    expect(tokens()).toBe(60);
    expect(sessions()).toBe(1);
    expect(importReport(30).days.at(-1)!.sessions).toBe(1);
  });

  it('counts a sub-agent once when Grok Build holds it and only Cursor holds the parent', async () => {
    await grokSession('task-child', said(40, 40));
    await cursorFile('Users-x-Shop', 'parent', 40, 40);
    await cursorFile('Users-x-Shop', 'parent', 40, 40, { sub: 'task-child' });
    on('grok', 'cursor');
    await scanNow(['cursor', 'grok']);
    expect(tokens()).toBe(40);
    expect(sessions()).toBe(1);
  });

  it('takes the parent from Grok Build itself when Cursor is not read', async () => {
    const child = 'task-11111111-2222-3333-4444-555555555555';
    const plain = '99999999-2222-3333-4444-555555555555';
    await grokSession('parent', said(40, 40), { children: [child, plain] });
    await grokSession(child, said(40, 40));
    await grokSession(plain, said(40, 40));
    on('grok');
    await scanNow(['grok']);
    expect(agent('grok')).toMatchObject({ sessions: 1, tokens: 60 });
  });

  it('does not count a known sub-agent as a session of its own when no store names its parent', async () => {
    await grokSession('parent', said(40, 40));
    await grokSession('task-orphan', said(40, 40));
    on('grok');
    await scanNow(['grok']);
    expect(agent('grok')).toMatchObject({ sessions: 1, tokens: 40 });
  });
});

describe('5: growth is booked on the day it happened', () => {
  it('leaves earlier days as they were when a Grok Build session grows', async () => {
    await grokSession('s', said(400, 400), { at: noon(20) });
    on('grok');
    await scanNow(['grok']);
    await grokSession('s', [...said(400, 400), ...said(40, 0)], { at: noon(0) });
    await scanNow(['grok']);
    expect(daysOf('grok')).toEqual({ [dayOffset(today(), -20)]: 200, [today()]: 10 });
    expect(agent('grok')).toMatchObject({ sessions: 1, tokens: 210, replies: 2 + 0 });
  });

  it('does the same for a Cursor transcript, and books a shrunk file again', async () => {
    await cursorFile('Users-x-Shop', 'c', 400, 400, { at: noon(20) });
    on('cursor');
    await scanNow(['cursor']);
    await cursorFile('Users-x-Shop', 'c', 440, 400, { at: noon(5) });
    await scanNow(['cursor']);
    await cursorFile('Users-x-Shop', 'c', 480, 400, { at: noon(0) });
    await scanNow(['cursor']);
    expect(daysOf('cursor')).toEqual({ [dayOffset(today(), -20)]: 200, [dayOffset(today(), -5)]: 10, [today()]: 10 });
    // A full read again keeps the history too.
    const { startScan, scanBusy } = await import('../import/scan');
    startScan({ sources: ['cursor'], full: true });
    while (scanBusy()) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(daysOf('cursor')).toEqual({ [dayOffset(today(), -20)]: 200, [dayOffset(today(), -5)]: 10, [today()]: 10 });
    await cursorFile('Users-x-Shop', 'c', 40, 40, { at: noon(1) });
    await scanNow(['cursor']);
    expect(daysOf('cursor')).toEqual({ [dayOffset(today(), -1)]: 20 });
  });

  it('keeps the earlier days of an OpenCode session whose totals grow', async () => {
    const dir = path.join(home, '.local', 'share', 'opencode');
    await mkdir(dir, { recursive: true });
    const write = (tokens: number, at: number) => {
      const db = new DatabaseSync(path.join(dir, 'opencode.db'));
      db.exec('CREATE TABLE IF NOT EXISTS session_v2 (id TEXT PRIMARY KEY, directory TEXT, model TEXT, time_updated INTEGER, tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER, tokens_cache_write INTEGER)');
      db.prepare('INSERT OR REPLACE INTO session_v2 VALUES (?,?,?,?,?,?,?,?)').run('s', '/w/Shop', 'm', at, tokens, 0, 0, 0);
      db.close();
    };
    write(100, noon(9));
    on('opencode');
    await scanNow(['opencode']);
    write(130, noon(0));
    await scanNow(['opencode']);
    expect(importReport(30).days.filter((d) => d.tokens).map((d) => [d.day, d.tokens])).toEqual([[dayOffset(today(), -9), 100], [today(), 30]]);
  });
});

describe('6: a deleted or locked file does not take other figures with it', () => {
  it('drops only the missing Cursor file, without reading the rest again', async () => {
    const gone = await cursorFile('Users-x-Shop', 'a', 40, 40);
    const locked = await cursorFile('Users-x-Shop', 'b', 80, 80);
    on('cursor');
    await scanNow(['cursor']);
    await rm(gone);
    await chmod(locked, 0o000);
    const [outcome] = await scanNow(['cursor']);
    expect(outcome).toMatchObject({ filesRead: 0, filesCached: 1, filesFailed: 0 });
    expect(agent('cursor').tokens).toBe(40);
  });

  it('keeps a shared Claude Code reply, and a locked file, when another file is deleted', async () => {
    const first = await claudeFile('a', [['shared', 10], ['only-a', 1]]);
    await claudeFile('b', [['shared', 10], ['only-b', 100]]);
    const locked = await claudeFile('c', [['only-c', 1000]]);
    on('claude-code');
    await scanNow(['claude-code']);
    expect(agent('claude-code').tokens).toBe(1111);
    await rm(first);
    await chmod(locked, 0o000);
    const [outcome] = await scanNow(['claude-code']);
    expect(outcome).toMatchObject({ filesRead: 1, filesFailed: 1 });
    expect(agent('claude-code').tokens).toBe(1110);
    // The locked file is tried again once it can be read, and nothing is counted twice.
    await chmod(locked, 0o600);
    await scanNow(['claude-code']);
    expect(agent('claude-code').tokens).toBe(1110);
  });
});

describe('9: a run Codoptic started is left out whichever store holds it', () => {
  it.each(['cursor', 'grok'] as const)('excludes a session noted under %s from both', async (noted) => {
    await grokSession('mine', said(40, 40));
    await cursorFile('Users-x-Shop', 'mine', 40, 40);
    await cursorFile('Users-x-Shop', 'mine', 40, 40, { sub: 'mine-sub' });
    noteOwnSession(noted, hashName('mine'));
    on('grok', 'cursor');
    await scanNow(['grok', 'cursor']);
    expect(importReport(30).totals).toMatchObject({ tokens: 0, sessions: 0 });
  });
});

describe('10: reading a WAL database leaves no file behind', () => {
  it('creates no -wal or -shm in the agent folder', async () => {
    await grokSession('w', said(40, 40));
    const file = path.join(grokDir('w'), 'session.sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL');
    db.close();
    expect((await readdir(grokDir('w'))).sort()).toEqual(['meta.json', 'session.sqlite']);
    on('grok');
    expect((await scanNow(['grok']))[0]).toMatchObject({ filesRead: 1, filesFailed: 0 });
    expect(agent('grok').tokens).toBe(20);
    expect((await readdir(grokDir('w'))).sort()).toEqual(['meta.json', 'session.sqlite']);
  });

  it('still reads what is only in the -wal file', async () => {
    await grokSession('w', said(40, 40));
    const db = new DatabaseSync(path.join(grokDir('w'), 'session.sqlite'));
    db.exec('PRAGMA journal_mode = WAL');
    db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)').run('agentKv:blob:zz', Buffer.from(JSON.stringify({ role: 'user', content: chars(400) })));
    on('grok');
    await scanNow(['grok']);
    db.close();
    expect(agent('grok').tokens).toBe(120);
  });
});

describe('the stored record moves on from the version before', () => {
  it('keeps the rows, then reads Cursor and Grok Build again without booking history twice', async () => {
    await cursorFile('Users-x-Shop', 'c', 400, 400, { at: noon(3) });
    on('cursor');
    await scanNow(['cursor']);
    // Put the record back to the shape version 3 left.
    const conn = importStore()!;
    conn.exec(`DROP INDEX import_rows_by_own; DROP INDEX own_sessions_by_session; DROP TABLE session_links;
      ALTER TABLE import_rows DROP COLUMN own; ALTER TABLE import_rows DROP COLUMN parent; ALTER TABLE import_rows DROP COLUMN child;
      PRAGMA user_version = 3`);
    resetImportStoreForTests();
    expect(agent('cursor').tokens).toBe(200);
    expect((await scanNow(['cursor']))[0]).toMatchObject({ filesRead: 1 });
    expect(daysOf('cursor')).toEqual({ [dayOffset(today(), -3)]: 200 });
  });
});
