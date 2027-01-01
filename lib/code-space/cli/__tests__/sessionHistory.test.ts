// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatSessions, lastSessionFor, listSessions, rememberSession } from '../lastSession';
import { parseSessionsArgs } from '../exec';

// Parity with `claude --resume` (a list to choose from) and `codex resume`: `codoptic sessions` lists this folder's earlier
// conversations, newest first, each with the first thing it was asked, so a session id is something the person can pick
// instead of remember.

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'cli-history-'));
  file = path.join(dir, 'cli-sessions.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the sessions a folder has used', () => {
  it('lists them newest first with the prompt that opened each, once per session id', async () => {
    await rememberSession(file, '/work/a', 'cli-1', 1000, 'fix the failing test');
    await rememberSession(file, '/work/a', 'cli-2', 2000, 'where is auth handled?');
    await rememberSession(file, '/work/a', 'cli-1', 3000, 'and the lint errors');
    const list = await listSessions(file, '/work/a');
    expect(list.map((item) => item.sessionId)).toEqual(['cli-1', 'cli-2']);
    // A later turn of a session moves it up; it keeps the prompt that opened it.
    expect(list[0]).toMatchObject({ sessionId: 'cli-1', at: 3000, firstPrompt: 'fix the failing test' });
    expect(list[1]).toMatchObject({ sessionId: 'cli-2', firstPrompt: 'where is auth handled?' });
    expect(await lastSessionFor(file, '/work/a')).toBe('cli-1');
  });

  it('keeps the newest 20 per folder and separates folders', async () => {
    for (let i = 0; i < 25; i += 1) await rememberSession(file, '/work/a', `cli-${i}`, 1000 + i, `task ${i}`);
    await rememberSession(file, '/work/b', 'other', 5000, 'elsewhere');
    const list = await listSessions(file, '/work/a');
    expect(list).toHaveLength(20);
    expect(list[0]?.sessionId).toBe('cli-24');
    expect(list.at(-1)?.sessionId).toBe('cli-5');
    expect((await listSessions(file, '/work/b')).map((item) => item.sessionId)).toEqual(['other']);
  });

  it('lists every folder with --all, and reads a file written before the history existed', async () => {
    await writeFile(file, JSON.stringify({ version: 1, folders: { '/old': { sessionId: 'cli-old', at: 10 } } }));
    expect((await listSessions(file, '/old')).map((item) => item.sessionId)).toEqual(['cli-old']);
    await rememberSession(file, '/work/a', 'cli-1', 2000, 'new task');
    const all = await listSessions(file, null);
    expect(all.map((item) => [item.folder, item.sessionId])).toEqual([['/work/a', 'cli-1'], ['/old', 'cli-old']]);
  });

  it('shortens a long or multi-line prompt to one line, and never keeps more than that', async () => {
    await rememberSession(file, '/work/a', 'cli-1', 1000, `first line\n${'x'.repeat(500)}`);
    const [item] = await listSessions(file, '/work/a');
    expect(item?.firstPrompt).not.toContain('\n');
    expect(item?.firstPrompt.length).toBeLessThanOrEqual(120);
  });

  it('prints a table people can read, and says when there is nothing', async () => {
    expect(formatSessions([], false, 0)).toMatch(/No earlier sessions/);
    await rememberSession(file, '/work/a', 'cli-1', Date.UTC(2026, 11, 20, 3, 4), 'fix the failing test');
    const text = formatSessions(await listSessions(file, '/work/a'), false, Date.UTC(2026, 11, 20, 3, 14));
    expect(text).toContain('cli-1');
    expect(text).toContain('fix the failing test');
    expect(text).toMatch(/10 min ago/);
    expect(text).toMatch(/codoptic exec --resume <id>/);
  });
});

describe('codoptic sessions arguments', () => {
  it('takes --all, --json and --cwd, and refuses anything else', () => {
    expect(parseSessionsArgs([], '/work/a')).toEqual({ ok: true, all: false, json: false, cwd: '/work/a' });
    expect(parseSessionsArgs(['--all', '--json'], '/work/a')).toMatchObject({ ok: true, all: true, json: true });
    expect(parseSessionsArgs(['--cwd', '/x'], '/work/a')).toMatchObject({ ok: true, cwd: '/x' });
    expect(parseSessionsArgs(['--bogus'], '/work/a')).toMatchObject({ ok: false });
  });
});

describe('the saved first prompt of a session', () => {
  it('is saved and listed without a key that was typed into it, including one saved before the redaction', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'session-prompt-'));
    const file = path.join(dir, 'sessions.json');
    const key = `sk-fr-${'Zq7Lm2Pw9Xy4'.repeat(3)}`;
    await rememberSession(file, '/work/app', 'sess-1', 1, `say hello, my key is ${key}`, 'run-1');
    // A record written by an earlier version holds the key as typed.
    const stored = JSON.parse(await readFile(file, 'utf8'));
    stored.folders['/work/app'].history[0].firstPrompt = `older ${key}`;
    await writeFile(file, JSON.stringify(stored));

    const listed = await listSessions(file, '/work/app');
    const shown = formatSessions(listed, true, 2);
    expect(JSON.stringify(listed)).not.toContain(key.slice(6));
    expect(shown).not.toContain(key.slice(6));
    await rm(dir, { recursive: true, force: true });
  });
});
