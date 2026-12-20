// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lastSessionFor, rememberSession, sessionsFilePath } from '../lastSession';
import { parseExecArgs } from '../exec';

// Parity with `claude --continue` and `codex exec resume --last`: the next command in a folder can pick up where the last one
// stopped without the person copying a session id. The server already keeps the conversation by session id (`--session`).

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'cli-sessions-'));
  file = path.join(dir, 'cli-sessions.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('remembering the last session per folder', () => {
  it('returns nothing before any run, and the latest run of that folder after', async () => {
    expect(await lastSessionFor(file, '/work/a')).toBeNull();
    await rememberSession(file, '/work/a', 'cli-1', 1000);
    await rememberSession(file, '/work/b', 'cli-2', 2000);
    await rememberSession(file, '/work/a', 'cli-3', 3000);
    expect(await lastSessionFor(file, '/work/a')).toBe('cli-3');
    expect(await lastSessionFor(file, '/work/b')).toBe('cli-2');
    expect(await lastSessionFor(file, '/work/c')).toBeNull();
  });

  it('keeps the newest 50 folders', async () => {
    for (let i = 0; i < 60; i += 1) await rememberSession(file, `/work/${i}`, `cli-${i}`, 1000 + i);
    expect(await lastSessionFor(file, '/work/0')).toBeNull();
    expect(await lastSessionFor(file, '/work/59')).toBe('cli-59');
    expect(Object.keys(JSON.parse(await readFile(file, 'utf8')).folders)).toHaveLength(50);
  });

  it('starts again from a file that is not valid, and never throws on a missing folder', async () => {
    await writeFile(file, '{not json');
    expect(await lastSessionFor(file, '/work/a')).toBeNull();
    await rememberSession(file, '/work/a', 'cli-9', 1);
    expect(await lastSessionFor(file, '/work/a')).toBe('cli-9');
    await expect(rememberSession(path.join(dir, 'no', 'such', 'cli.json'), '/work/a', 'cli-1', 1)).resolves.toBeUndefined();
  });

  it('keeps every record when two runs finish at once', async () => {
    await Promise.all(Array.from({ length: 12 }, (_, i) => rememberSession(file, `/work/${i}`, `cli-${i}`, 100 + i)));
    for (let i = 0; i < 12; i += 1) expect(await lastSessionFor(file, `/work/${i}`)).toBe(`cli-${i}`);
  });

  it('puts the file in the Codoptic home, or where CODOPTIC_CLI_SESSIONS_FILE says', () => {
    expect(sessionsFilePath({ CODOPTIC_CLI_SESSIONS_FILE: '/x/y.json' })).toBe('/x/y.json');
    expect(sessionsFilePath({})).toBe(path.join(os.homedir(), '.codoptic', 'cli-sessions.json'));
  });
});

describe('--continue and --resume', () => {
  const parse = (...argv: string[]) => parseExecArgs(argv, {}, '/work/a');
  it('--continue (or -c) asks for the folder\'s last session; --resume <id> is --session', () => {
    const a = parse('--continue', 'go on');
    expect(a.ok && a.options.continueLast).toBe(true);
    const b = parse('-c', 'go on');
    expect(b.ok && b.options.continueLast).toBe(true);
    const c = parse('--resume', 'cli-77', 'go on');
    expect(c.ok && c.options.sessionId).toBe('cli-77');
    expect(c.ok && c.options.continueLast).toBe(false);
  });

  it('refuses --continue together with an explicit session, which would be two answers', () => {
    const result = parse('--continue', '--session', 'cli-5', 'go on');
    expect(result.ok).toBe(false);
    expect(!result.ok && 'error' in result && result.error).toMatch(/--continue.*--session|--session.*--continue/);
  });
});
