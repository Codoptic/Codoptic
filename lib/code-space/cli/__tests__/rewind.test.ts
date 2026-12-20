// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lastRunFor, rememberSession } from '../lastSession';
import { parseRewindArgs, runRewind, type RewindDeps } from '../rewind';
import { EXIT } from '../exec';

// Parity with Claude Code's /rewind and Codex's undo, from the command line: `codoptic rewind [run-id]` shows what going back to
// the start of a run would change, and `--yes` does it. It uses the server's own by-run restore route, so the whole-tree
// snapshot, the workspace lock and the undo snapshot all apply unchanged.

describe('parseRewindArgs', () => {
  it('defaults to a preview of the folder\'s last run, and reads the run id, --yes, --json, --cwd and --base-url', () => {
    expect(parseRewindArgs([], {}, '/work/a')).toEqual({ ok: true, options: { runId: '', yes: false, json: false, cwd: '/work/a', baseUrl: 'http://127.0.0.1:3000' } });
    const parsed = parseRewindArgs(['run:123', '--yes', '--json', '--cwd', '/work/b', '--base-url', 'http://localhost:4000'], {}, '/work/a');
    expect(parsed).toEqual({ ok: true, options: { runId: 'run:123', yes: true, json: true, cwd: '/work/b', baseUrl: 'http://localhost:4000' } });
    expect(parseRewindArgs([], { CODOPTIC_URL: 'http://127.0.0.1:3210' }, '/w')).toMatchObject({ ok: true, options: { baseUrl: 'http://127.0.0.1:3210' } });
  });

  it('refuses an unknown option, a second run id, and a server that is not this machine unless --allow-remote is given', () => {
    expect(parseRewindArgs(['--force'], {}, '/w')).toMatchObject({ ok: false });
    expect(parseRewindArgs(['a', 'b'], {}, '/w')).toMatchObject({ ok: false, error: expect.stringMatching(/one run id/) });
    expect(parseRewindArgs(['--base-url', 'https://example.com'], {}, '/w')).toMatchObject({ ok: false, error: expect.stringMatching(/--allow-remote/) });
    expect(parseRewindArgs(['--base-url', 'https://example.com', '--allow-remote'], {}, '/w')).toMatchObject({ ok: true });
  });
});

describe('the run a folder last used', () => {
  let dir: string;
  let file: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'cli-rewind-'));
    file = path.join(dir, 'cli-sessions.json');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('remembers the newest run of the folder and keeps the sessions list as it was', async () => {
    await rememberSession(file, '/work/a', 'cli-1', 1000, 'first', 'run:1');
    await rememberSession(file, '/work/a', 'cli-2', 2000, 'second', 'run:2');
    await rememberSession(file, '/work/b', 'cli-3', 3000, 'elsewhere', 'run:3');
    expect(await lastRunFor(file, '/work/a')).toBe('run:2');
    expect(await lastRunFor(file, '/work/b')).toBe('run:3');
    expect(await lastRunFor(file, '/work/none')).toBeNull();
  });

  it('skips a session whose run never reached the server and finds an older one that did', async () => {
    await rememberSession(file, '/work/a', 'cli-1', 1000, 'first', 'run:1');
    await rememberSession(file, '/work/a', 'cli-2', 2000, 'second');
    expect(await lastRunFor(file, '/work/a')).toBe('run:1');
  });
});

describe('runRewind', () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  let out = '';
  let err = '';

  function deps(respond: (url: string, method: string) => Response | Promise<Response>): RewindDeps {
    calls.length = 0;
    out = '';
    err = '';
    return {
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ url, method, headers: (init?.headers ?? {}) as Record<string, string> });
        return respond(url, method);
      }) as typeof fetch,
      headers: () => ({ authorization: 'Bearer test-token' }),
      stdout: (text) => void (out += text),
      stderr: (text) => void (err += text),
    };
  }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const options = { runId: 'run:42', yes: false, json: false, cwd: '/work/a', baseUrl: 'http://127.0.0.1:3000' };

  it('previews what a rewind would change and does not change anything without --yes', async () => {
    const code = await runRewind(options, deps(() => json({ available: true, snapshotId: 'a'.repeat(40), takenAt: 1000, files: [{ path: 'src/a.ts', status: 'modified' }, { path: 'src/new.ts', status: 'added' }, { path: 'old.txt', status: 'deleted' }] })));
    expect(code).toBe(EXIT.ok);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'http://127.0.0.1:3000/api/code-space/checkpoints/by-run/run%3A42/restore' });
    expect(calls[0]?.headers.authorization).toBe('Bearer test-token');
    expect(out).toMatch(/3 files/);
    expect(out).toMatch(/modified\s+src\/a\.ts/);
    expect(out).toMatch(/src\/new\.ts/);
    expect(out).toMatch(/codoptic rewind run:42 --yes/);
  });

  it('says so when a run has nothing to go back to, and when the run has changed nothing', async () => {
    expect(await runRewind(options, deps(() => json({ available: false, files: [] })))).toBe(EXIT.failed);
    expect(err).toMatch(/no snapshot/i);
    expect(await runRewind(options, deps(() => json({ available: true, snapshotId: 'b'.repeat(40), takenAt: 1, files: [] })))).toBe(EXIT.ok);
    expect(out).toMatch(/nothing to rewind|already match/i);
  });

  it('with --yes puts the files back and reports what changed and the undo snapshot', async () => {
    const code = await runRewind({ ...options, yes: true }, deps((_url, method) => (method === 'POST'
      ? json({ restored: true, snapshotId: 'a'.repeat(40), files: ['src/a.ts'], deleted: ['src/new.ts'], skipped: [], undoSnapshotId: 'c'.repeat(40) })
      : json({ available: true, snapshotId: 'a'.repeat(40), takenAt: 1, files: [{ path: 'src/a.ts', status: 'modified' }] }))));
    expect(code).toBe(EXIT.ok);
    expect(calls.map((call) => call.method)).toEqual(['GET', 'POST']);
    expect(out).toMatch(/Rewound: 1 file restored, 1 removed/);
    expect(out).toContain('c'.repeat(40));
  });

  it('prints the server\'s reason when the rewind is refused, and exits 1', async () => {
    const code = await runRewind({ ...options, yes: true }, deps((_url, method) => (method === 'POST'
      ? json({ restored: false, error: 'Another run is changing this project right now. Stop it first, then rewind.' }, 409)
      : json({ available: true, snapshotId: 'a'.repeat(40), takenAt: 1, files: [{ path: 'a', status: 'modified' }] }))));
    expect(code).toBe(EXIT.failed);
    expect(err).toMatch(/Another run is changing this project/);
  });

  it('exits 4 when the server cannot be reached, and prints one JSON object with --json', async () => {
    expect(await runRewind(options, deps(() => { throw new Error('connect ECONNREFUSED'); }))).toBe(EXIT.connection);
    expect(err).toMatch(/could not reach/i);
    const code = await runRewind({ ...options, json: true }, deps(() => json({ available: true, snapshotId: 'a'.repeat(40), takenAt: 1, files: [{ path: 'a', status: 'added' }] })));
    expect(code).toBe(EXIT.ok);
    expect(JSON.parse(out)).toMatchObject({ run_id: 'run:42', available: true, applied: false, files: [{ path: 'a', status: 'added' }] });
  });
});
