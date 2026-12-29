import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addToQueue, approveCheck, changeHeld, mergeAnyway, readQueue, removeFromQueue, reorderQueue, runQueue, setQueuePaused, type QueueDeps } from '../mergeQueue';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { copyIdFor, copyRecordFor, startSessionCopy } from '../sessionCopy';
import { runScreen, type ScreenDeps } from '../mergeConflictScreen';
import { copyWorkRoot } from '../mergeSession';
import { worktreePath } from '../worktreeManager';

// Real git in throwaway folders: copies queued, merged one at a time, held on a conflict or a failed check without stopping
// the others, waiting on uncommitted work, and kept across a restart. Checks and the in-use test are stubbed; nothing else is.
let dir: string;
let repo: string;
const green: QueueDeps = { inUse: async () => false, checks: async () => ({ status: 'passed', ran: [], cached: [], note: 'Checks pass.' }) };
const screenDeps: ScreenDeps = { checks: async () => ({ ok: true, output: '' }), agent: async () => ({ ok: true }) };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const read = (file: string) => readFileSync(path.join(repo, file), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'merge-queue-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'project');
  git(dir, 'init', '-q', '-b', 'main', repo);
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n');
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  await writeFile(path.join(repo, 'b.txt'), 'b\n');
  await writeFile(path.join(repo, 'shared.txt'), 'one\na\nb\nc\nd\nthree\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
});

/** A conversation's copy with one change to `file` saved on its branch. */
async function copyWith(sessionId: string, file: string, text: string): Promise<string> {
  const start = startSessionCopy(repo, sessionId, `Change ${file}`);
  if (!start.ok) throw new Error(start.reason);
  await writeFile(path.join(start.copy.path, file), text);
  git(start.copy.path, 'commit', '-q', '-am', `change ${file}`);
  return start.copy.branch;
}

describe('the queue list', () => {
  it('queues a copy that has changes, once, and refuses one with nothing to merge', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    expect(addToQueue(repo, 's-a')).toEqual({ ok: true });
    expect(addToQueue(repo, 's-a')).toEqual({ ok: true });
    expect(readQueue(repo).items).toHaveLength(1);
    startSessionCopy(repo, 's-empty', 'Nothing yet');
    expect(addToQueue(repo, 's-empty')).toMatchObject({ ok: false });
  });

  it('reorders the waiting copies, removes one, and pauses the queue', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    await copyWith('s-b', 'b.txt', 'b-copy\n');
    addToQueue(repo, 's-a');
    addToQueue(repo, 's-b');
    const [first, second] = readQueue(repo).items.map((item) => item.id);
    reorderQueue(repo, [second!, first!]);
    expect(readQueue(repo).items.map((item) => item.id)).toEqual([second, first]);
    expect(removeFromQueue(repo, second!)).toEqual({ ok: true });
    expect(readQueue(repo).items.map((item) => item.id)).toEqual([first]);
    setQueuePaused(repo, true);
    expect(await runQueue(repo, 'all', green)).toMatchObject({ ok: false });
    expect(git(repo, 'show', 'HEAD:a.txt')).toBe('a');
  });
});

describe('running the queue', () => {
  it('merges each copy in order, bringing it up to date and running its checks first', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    await copyWith('s-b', 'b.txt', 'b-copy\n');
    addToQueue(repo, 's-a');
    addToQueue(repo, 's-b');
    // The project moves on in a file no copy touches, so each copy has to be brought up to date before it merges.
    await writeFile(path.join(repo, 'shared.txt'), 'ONE-project\na\nb\nc\nd\nthree\n');
    git(repo, 'commit', '-q', '-am', 'project moves on');
    const run = await runQueue(repo, 'all', green);
    expect(run).toEqual({ ok: true, merged: [expect.stringContaining('codoptic/'), expect.stringContaining('codoptic/')], held: [] });
    expect(read('a.txt')).toBe('a-copy\n');
    expect(read('b.txt')).toBe('b-copy\n');
    expect(read('shared.txt')).toBe('ONE-project\na\nb\nc\nd\nthree\n');
    expect(readQueue(repo).items.map((item) => item.status)).toEqual(['merged', 'merged']);
  });

  it('holds a conflicting copy with its merge open, and merges the copies that do not depend on it', async () => {
    await copyWith('s-clash', 'shared.txt', 'ONE-copy\na\nb\nc\nd\nthree\n');
    await copyWith('s-fine', 'b.txt', 'b-copy\n');
    addToQueue(repo, 's-clash');
    addToQueue(repo, 's-fine');
    await writeFile(path.join(repo, 'shared.txt'), 'ONE-main\na\nb\nc\nd\nthree\n');
    git(repo, 'commit', '-q', '-am', 'main clash');
    const run = await runQueue(repo, 'all', green);
    expect(run).toMatchObject({ ok: true, held: [expect.stringContaining('codoptic/')] });
    const items = readQueue(repo).items;
    expect(items[0]).toMatchObject({ status: 'held', hold: 'conflict' });
    expect(items[0]!.reason).toContain('shared.txt');
    expect(items[0]!.reason).toContain('conflict screen');
    expect(items[1]!.status).toBe('merged');
    expect(read('b.txt')).toBe('b-copy\n');
    // The conflict is in the copy's own folder, where it was brought up to date; the conflict screen finds it there.
    expect(copyWorkRoot(repo, 's-clash')).toBe(worktreePath(repo, copyIdFor('s-clash')));
  });

  it('merges a held copy once its conflict is settled on the screen', async () => {
    await copyWith('s-clash', 'shared.txt', 'ONE-copy\na\nb\nc\nd\nthree\n');
    addToQueue(repo, 's-clash');
    await writeFile(path.join(repo, 'shared.txt'), 'ONE-main\na\nb\nc\nd\nthree\n');
    git(repo, 'commit', '-q', '-am', 'main clash');
    await runQueue(repo, 'all', green);
    expect(readQueue(repo).items[0]!.hold).toBe('conflict');
    const target = { kind: 'copy' as const, sessionId: 's-clash' };
    const state = await runScreen(repo, target, { action: 'state' }, screenDeps);
    if (!state.ok) throw new Error(state.reason);
    const shared = state.files[0]!;
    const saved = await runScreen(repo, target, { action: 'save', path: 'shared.txt', hash: shared.hash, how: { kind: 'choices', choices: [{ pick: 'ours' }] } }, screenDeps);
    expect(saved.ok).toBe(true);
    const settled = await runScreen(repo, target, { action: 'continue' }, screenDeps);
    expect(settled.ok).toBe(true);
    changeHeld(repo, copyIdFor('s-clash'), 'retry');
    expect(await runQueue(repo, 'all', green)).toMatchObject({ ok: true, merged: [expect.any(String)], held: [] });
    expect(read('shared.txt')).toBe('ONE-copy\na\nb\nc\nd\nthree\n');
  });

  it('holds a copy whose checks fail, and leaves the project as it was', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const before = git(repo, 'rev-parse', 'HEAD');
    const failing: QueueDeps = { inUse: async () => false, checks: async () => ({ status: 'failed', command: 'npm test', lines: ['syntax error'], note: 'npm test fails in the copy.' }) };
    await runQueue(repo, 'all', failing);
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'held', hold: 'checks' });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before);
  });

  it('holds a copy stacked on a held copy until that one is merged', async () => {
    await copyWith('s-base', 'shared.txt', 'ONE-copy\na\nb\nc\nd\nthree\n');
    const baseBranch = copyRecordFor(repo, 's-base')!.branch;
    await writeFile(path.join(repo, 'shared.txt'), 'ONE-main\na\nb\nc\nd\nthree\n');
    git(repo, 'commit', '-q', '-am', 'main clash');
    const stacked = startSessionCopy(repo, 's-stack', 'Stacked', { onto: baseBranch });
    if (!stacked.ok) throw new Error(stacked.reason);
    await writeFile(path.join(stacked.copy.path, 'b.txt'), 'b-stacked\n');
    git(stacked.copy.path, 'commit', '-q', '-am', 'stacked change');
    addToQueue(repo, 's-base');
    addToQueue(repo, 's-stack');
    await runQueue(repo, 'all', green);
    const items = readQueue(repo).items;
    expect(items[0]).toMatchObject({ hold: 'conflict' });
    expect(items[1]).toMatchObject({ status: 'held', hold: 'dependency' });
  });

  it('waits, and changes nothing, while the person has uncommitted work in the project folder', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    await writeFile(path.join(repo, 'b.txt'), 'the person is editing this\n');
    const reply = await runQueue(repo, 'all', green);
    expect(reply).toMatchObject({ ok: true, merged: [], waitingFor: expect.stringContaining('b.txt') });
    // The panel reads the queue again: the reason is still there, and goes once the work is put aside.
    expect(readQueue(repo).waitingFor).toContain('b.txt');
    const edited = read('b.txt');
    execFileSync('git', ['checkout', '--', 'b.txt'], { cwd: repo });
    expect(readQueue(repo).waitingFor).toBeUndefined();
    await writeFile(path.join(repo, 'b.txt'), edited);
    expect(readQueue(repo).items[0]!.status).toBe('waiting');
    expect(read('a.txt')).toBe('a\n');
    expect(read('b.txt')).toBe('the person is editing this\n');
  });

  it('never runs two at once in one project', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const slow: QueueDeps = { inUse: async () => false, checks: () => new Promise((resolve) => setTimeout(() => resolve({ status: 'passed', ran: [], cached: [], note: '' }), 200)) };
    const first = runQueue(repo, 'all', slow);
    expect(await runQueue(repo, 'all', slow)).toMatchObject({ ok: false, reason: expect.stringContaining('already running') });
    await first;
  });

  it('finds a copy that was running when the app stopped waiting again, and retry puts it back in line', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const saved = readQueue(repo);
    // Simulate a restart: the saved queue says running, and nothing is running in this process.
    const file = projectStatePath(repo, 'merge-queue.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ paused: false, items: saved.items.map((item) => ({ ...item, status: 'running' })) }));
    // Waiting again: the next run checks it from the start. Retry is still there for a copy that is held.
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'waiting' });
    expect(changeHeld(repo, saved.items[0]!.id, 'retry')).toEqual({ ok: true });
    expect(readQueue(repo).items[0]!.status).toBe('waiting');
  });

  it('keeps the last lines of a failed check on the held copy', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const failing: QueueDeps = { inUse: async () => false, checks: async () => ({ status: 'failed', command: 'npm test', lines: ['FAIL a.test.ts'], note: 'npm test fails in the copy.' }) };
    await runQueue(repo, 'all', failing);
    expect(readQueue(repo).items[0]).toMatchObject({ hold: 'checks', failure: { command: 'npm test', lines: ['FAIL a.test.ts'] } });
  });

  it('holds a command that needs approval, names it, and runs it only once approved', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const id = readQueue(repo).items[0]!.id;
    const needs: QueueDeps = { inUse: async () => false, checks: async () => ({ status: 'needs_approval', command: 'npm run deploy', key: 'npm run deploy' }) };
    await runQueue(repo, 'all', needs);
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'held', hold: 'approval', pending: 'npm run deploy' });
    expect(readQueue(repo).items[0]!.reason).toContain('Needs your OK to run npm run deploy');
    expect(approveCheck(repo, id, 'npm run other')).toMatchObject({ ok: false });
    expect(approveCheck(repo, id, 'npm run deploy')).toEqual({ ok: true });
    expect(readQueue(repo).items[0]).toMatchObject({ status: 'waiting', approved: ['npm run deploy'] });
  });

  it('merges a copy held by a failed check only when the person says so', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    addToQueue(repo, 's-a');
    const id = readQueue(repo).items[0]!.id;
    const failing: QueueDeps = { inUse: async () => false, checks: async () => ({ status: 'failed', command: 'npm test', lines: ['x'], note: 'fails' }) };
    await runQueue(repo, 'all', failing);
    expect(mergeAnyway(repo, id)).toEqual({ ok: true });
    expect(await runQueue(repo, 'all', failing)).toMatchObject({ ok: true, merged: [expect.any(String)] });
    expect(read('a.txt')).toBe('a-copy\n');
  });

  it('merges the next copy only when asked for one', async () => {
    await copyWith('s-a', 'a.txt', 'a-copy\n');
    await copyWith('s-b', 'b.txt', 'b-copy\n');
    addToQueue(repo, 's-a');
    addToQueue(repo, 's-b');
    const reply = await runQueue(repo, 'next', green);
    expect(reply).toMatchObject({ ok: true, merged: [expect.any(String)] });
    expect(readQueue(repo).items.map((item) => item.status)).toEqual(['merged', 'waiting']);
  });
});

