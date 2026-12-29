import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { addToQueue, changeHeld, mergeAnyway, readQueue, removeFromQueue, runQueue, setQueuePaused, type QueueDeps } from '../mergeQueue';
import { copyIdFor, startSessionCopy } from '../sessionCopy';

// The queue while it runs: what the person does during a run is kept, a copy is checked again when the project moved, and a
// restart mid-run leaves the copy waiting. Real git in throwaway folders; only the checks and the in-use test are stubbed.
let dir: string;
let repo: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const passed = { status: 'passed' as const, ran: [], cached: [], note: 'Checks pass.' };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'merge-queue-race-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'project');
  git(dir, 'init', '-q', '-b', 'main', repo);
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  await writeFile(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

async function copyWith(sessionId: string, file: string, text: string): Promise<void> {
  const start = startSessionCopy(repo, sessionId, `Change ${file}`);
  if (!start.ok) throw new Error(start.reason);
  await writeFile(path.join(start.copy.path, file), text);
  git(start.copy.path, 'commit', '-q', '-am', `change ${file}`);
}

describe('the queue during a run', () => {
  it('keeps a pause and a removal made during a run, and never merges a removed copy', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    await copyWith('s-b', 'b.txt', 'b-copy\n');
    addToQueue(repo, 's-a');
    addToQueue(repo, 's-b');
    const idB = copyIdFor('s-b');
    let fired = false;
    const deps: QueueDeps = {
      inUse: async () => false,
      checks: async () => {
        if (!fired) {
          fired = true;
          setQueuePaused(repo, true);
          removeFromQueue(repo, idB);
        }
        return passed;
      },
    };
    const run = await runQueue(repo, 'all', deps);
    const state = readQueue(repo);
    expect(state.paused).toBe(true);
    expect(state.items.map((item) => item.sessionId)).toEqual(['s-a']);
    expect(state.items[0]!.status).toBe('waiting');
    expect(run).toMatchObject({ ok: true, merged: [] });
    expect(readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('b\n');
  });

  it('keeps a skip pressed on a waiting copy during a run', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    await copyWith('s-b', 'b.txt', 'b-copy\n');
    addToQueue(repo, 's-a');
    addToQueue(repo, 's-b');
    const idB = copyIdFor('s-b');
    let fired = false;
    const deps: QueueDeps = {
      inUse: async () => false,
      checks: async () => {
        if (!fired) {
          fired = true;
          changeHeld(repo, idB, 'skip');
        }
        return passed;
      },
    };
    await runQueue(repo, 'all', deps);
    const b = readQueue(repo).items.find((item) => item.sessionId === 's-b');
    expect(b).toMatchObject({ status: 'skipped' });
    expect(readFileSync(path.join(repo, 'b.txt'), 'utf8')).toBe('b\n');
  });

  it('checks a copy again when the project moved while its checks ran, and never merges unchecked', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    let calls = 0;
    const deps: QueueDeps = {
      inUse: async () => false,
      checks: async () => {
        calls += 1;
        if (calls === 1) {
          await writeFile(path.join(repo, 'moved.txt'), 'moved\n');
          git(repo, 'add', '-A');
          git(repo, 'commit', '-q', '-m', 'project moved');
        }
        return passed;
      },
    };
    const run = await runQueue(repo, 'all', deps);
    expect(calls).toBe(2);
    expect(run).toMatchObject({ ok: true, merged: [expect.stringContaining('codoptic/')] });
    expect(readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('a-copy\n');
  });

  it('clears the merge-anyway choice once it has been used', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const failing: QueueDeps = { inUse: async () => false, checks: async () => ({ status: 'failed', command: 'npm test', lines: ['boom'], note: 'npm test fails in the copy.' }) };
    await runQueue(repo, 'all', failing);
    const id = copyIdFor('s-a');
    expect(mergeAnyway(repo, id)).toEqual({ ok: true });
    await runQueue(repo, 'all', { inUse: async () => false, checks: async () => passed });
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'merged' });
    expect(readQueue(repo).items[0]!.skipChecks).toBeFalsy();
  });

  it('keeps the approval key of a command, not only its text', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    await runQueue(repo, 'all', { inUse: async () => false, checks: async () => ({ status: 'needs_approval', command: 'npm test', key: 'npm test #abc123def456' }) });
    expect(readQueue(repo).items[0]).toMatchObject({ hold: 'approval', pending: 'npm test #abc123def456' });
  });

  it('brings a copy left running by a restart back to waiting', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const file = projectStatePath(repo, 'merge-queue.json');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { items: Array<{ status: string }> };
    saved.items[0]!.status = 'running';
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(saved));
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'waiting' });
  });

  it('refuses a second run while one is already going in the project', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const slow: QueueDeps = { inUse: async () => false, checks: async () => { await held; return passed; } };
    const first = runQueue(repo, 'all', slow);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await runQueue(repo, 'all', slow)).toMatchObject({ ok: false });
    release();
    expect(await first).toMatchObject({ ok: true });
  });
});
