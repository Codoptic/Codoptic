import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { usageView } from '../api';
import { importReport } from '../import/api';
import { scanNow } from '../import/scan';
import { resetImportStoreForTests, turnOff, turnOn } from '../import/store';
import { resetUsageForTests } from '../ledger';

/** Fixture Grok Build and Cursor stores in a temporary home. Nothing here reads the person's own folders. */

const setup = { state: process.env.CODOPTIC_STATE_DIR, home: process.env.CODOPTIC_IMPORT_HOME };
let root: string;
let home: string;
const MARKER = 'PROMPT-MARKER-DO-NOT-STORE';

/** A string of exactly `length` characters that carries the marker, so a leak of message text would show. */
const text = (length: number) => MARKER.padEnd(length, 'x');

async function grokSession(id: string, messages: unknown[], meta: Record<string, unknown> = {}) {
  const dir = path.join(home, '.grok', 'agent-host-daemon', 'sessions', id);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify({ sessionId: id, updatedAtMs: Date.now(), workspacePaths: ['/Users/x/Projects/Shop'], ...meta }));
  const db = new DatabaseSync(path.join(dir, 'session.sqlite'));
  db.exec('CREATE TABLE cursorDiskKV (key TEXT UNIQUE, value BLOB)');
  const insert = db.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
  messages.forEach((message, index) => insert.run(`agentKv:blob:${index}`, Buffer.from(JSON.stringify(message))));
  // Stores also hold binary blobs under the same prefix; they are not messages and must be passed over.
  insert.run('agentKv:blob:binary', Buffer.from([0, 1, 2, 250, 251]));
  insert.run('agentKv:blob:other-json', Buffer.from('{"surface":"x"}'));
  db.close();
}

const conversation = [
  { role: 'system', content: text(400), providerOptions: { cursor: { systemPromptFingerprint: { model: 'grok-4.7' } } } },
  { role: 'user', content: text(200) },
  {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: text(80), signature: 'S'.repeat(5000) },
      { type: 'text', text: text(40) },
      { type: 'tool-call', toolName: 'Read', args: { path: 'a'.repeat(9) } },
    ],
  },
  { role: 'tool', content: [{ type: 'tool-result', result: text(600) }] },
  { role: 'assistant', content: [{ type: 'text', text: text(120) }] },
];
// Read: 400 system + 200 user + 600 tool result = 1200 characters. Written: 80 + 40 + 20 (the arguments as JSON) + 120 = 260.
const INPUT = 300;
const OUTPUT = 65;

async function cursorTranscript(conversationId: string, lines: unknown[], sub?: string) {
  const dir = path.join(home, '.cursor', 'projects', 'Users-x-Downloads-Shop', 'agent-transcripts', conversationId, ...(sub ? ['subagents'] : []));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${sub ?? conversationId}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
}

const transcript = [
  { role: 'user', message: { content: [{ type: 'text', text: text(100) }] } },
  { role: 'assistant', message: { content: [{ type: 'text', text: text(48) }, { type: 'tool_use', name: 'Read', input: { p: 'abcd' } }] } },
  { type: 'turn_ended', status: 'success' },
];
// Read 100 characters; wrote 48 + 12 (the input as JSON).
const CURSOR_INPUT = 25;
const CURSOR_OUTPUT = 15;

const agent = (id: string) => importReport(7).agents.find((item) => item.agent === id);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'import-grok-'));
  home = path.join(root, 'home');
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

describe('Grok Build and Cursor, estimated from text', () => {
  it('estimates a Grok Build session from its messages, with its model and project', async () => {
    await grokSession('conv-a', conversation);
    turnOn('grok', Date.now());
    expect((await scanNow(['grok']))[0]).toMatchObject({ filesRead: 1, filesFailed: 0 });
    expect(agent('grok')).toMatchObject({ name: 'Grok Build', measure: 'estimate', input: INPUT, output: OUTPUT, tokens: INPUT + OUTPUT, replies: 2, sessions: 1, cacheRead: 0 });
    expect(agent('grok')?.models).toEqual([{ model: 'grok-4.7', tokens: INPUT + OUTPUT, replies: 2 }]);
    expect(agent('grok')?.projects).toEqual([{ project: 'Shop', tokens: INPUT + OUTPUT, sessions: 1 }]);
  });

  it('skips a session with no messages', async () => {
    await grokSession('conv-empty', []);
    turnOn('grok', Date.now());
    expect((await scanNow(['grok']))[0]).toMatchObject({ filesRead: 1, filesFailed: 0 });
    expect(agent('grok')).toMatchObject({ tokens: 0, sessions: 0 });
  });

  it('estimates Cursor transcripts, and counts a sub-agent under its conversation', async () => {
    await cursorTranscript('conv-c', transcript);
    await cursorTranscript('conv-c', transcript, 'sub-1');
    turnOn('cursor', Date.now());
    await scanNow(['cursor']);
    expect(agent('cursor')).toMatchObject({ measure: 'estimate', input: 2 * CURSOR_INPUT, output: 2 * CURSOR_OUTPUT, replies: 2, sessions: 1 });
  });

  it('counts a conversation that is in both stores once, under Grok Build', async () => {
    await grokSession('conv-both', conversation);
    await grokSession('task-sub-both', conversation);
    await cursorTranscript('conv-both', transcript);
    await cursorTranscript('conv-both', transcript, 'sub-both');
    await cursorTranscript('conv-only-cursor', transcript);
    turnOn('cursor', Date.now());
    await scanNow(['cursor']);
    expect(agent('cursor')).toMatchObject({ replies: 3, sessions: 2 });

    turnOn('grok', Date.now());
    await scanNow(['grok']);
    expect(agent('cursor')).toMatchObject({ replies: 1, sessions: 1, tokens: CURSOR_INPUT + CURSOR_OUTPUT });
    // The sub-agent belongs to the conversation its Cursor file sits in: one session, not two.
    expect(agent('grok')).toMatchObject({ replies: 4, sessions: 1 });
    const report = importReport(7);
    expect(report.totals.tokens).toBe(2 * (INPUT + OUTPUT) + CURSOR_INPUT + CURSOR_OUTPUT);
    expect(usageView({ days: 7 } as Parameters<typeof usageView>[0]).totals.tokens).toBe(report.totals.tokens);

    turnOff('grok');
    expect(agent('cursor')).toMatchObject({ replies: 3, sessions: 2 });
  });

  it('marks these tokens as estimated in the combined report', async () => {
    await grokSession('conv-a', conversation);
    turnOn('grok', Date.now());
    await scanNow(['grok']);
    expect(usageView({ days: 7 } as Parameters<typeof usageView>[0]).totals.estimatedShare).toBe(1);
  });

  it('keeps no message text, path or session id', async () => {
    await grokSession('conv-secret-id', conversation);
    await cursorTranscript('conv-cursor-id', transcript);
    turnOn('grok', Date.now());
    turnOn('cursor', Date.now());
    await scanNow(['grok', 'cursor']);
    resetImportStoreForTests();
    const bytes = (await readFile(path.join(root, 'state', 'usage-sources.sqlite'))).toString('latin1');
    for (const secret of [MARKER, 'conv-secret-id', 'conv-cursor-id', '/Users/x']) expect(bytes).not.toContain(secret);
  });
});
