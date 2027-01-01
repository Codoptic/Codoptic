import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/improve/try/route';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'improve-try-'));
const originalHome = process.env.HOME;
const originalState = process.env.CODOPTIC_STATE_DIR;

const body = (projectRoot: string, command: string, pattern = 'time: ([0-9.]+)') => ({
  projectRoot,
  command,
  rule: { kind: 'line', pattern },
});
const call = (payload: unknown) => POST(new Request('http://127.0.0.1/api/improve/try', { method: 'POST', body: JSON.stringify(payload), headers: { 'content-type': 'application/json' } }));
const commit = (repo: string, message: string) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', message]);

beforeAll(() => {
  process.env.HOME = path.join(tmp, 'home');
  process.env.CODOPTIC_STATE_DIR = path.join(tmp, 'state');
  mkdirSync(process.env.HOME, { recursive: true });
});
afterAll(() => {
  process.env.HOME = originalHome;
  process.env.CODOPTIC_STATE_DIR = originalState;
  rmSync(tmp, { recursive: true, force: true });
});

describe('POST /api/improve/try', () => {
  it('says in words when the folder is not a git project', async () => {
    const plain = path.join(tmp, 'plain');
    mkdirSync(plain, { recursive: true });
    const result = await (await call(body(plain, 'echo time: 1'))).json();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not a git project/);
  });

  it('says in words when the project has no commit yet', async () => {
    const fresh = path.join(tmp, 'fresh');
    execFileSync('git', ['init', '-q', fresh]);
    const result = await (await call(body(fresh, 'echo time: 1'))).json();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no commit yet/);
  });

  it('reads the number from the command output and shows a sample of it', async () => {
    const repo = path.join(tmp, 'repo');
    execFileSync('git', ['init', '-q', repo]);
    commit(repo, 'first');
    const result = await (await call(body(repo, 'echo "bench start"; echo "time: 42.5 ms"'))).json();
    expect(result.ok).toBe(true);
    expect(result.value).toBe(42.5);
    expect(result.sample).toContain('time: 42.5 ms');
  });

  it('says why no number was found, and leaves out unsaved files with a note', async () => {
    const repo = path.join(tmp, 'repo2');
    execFileSync('git', ['init', '-q', repo]);
    writeFileSync(path.join(repo, 'a.txt'), 'x');
    execFileSync('git', ['-C', repo, 'add', 'a.txt']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'first']);
    writeFileSync(path.join(repo, 'b.txt'), 'unsaved');
    const result = await (await call(body(repo, 'echo nothing useful'))).json();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/did not match|no number|pattern/i);
    expect(result.notices.join(' ')).toMatch(/left out/);
  });
});
