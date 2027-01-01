// @vitest-environment node
import { spawn, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// E1 point 4: a real comparison process is killed with SIGKILL in the middle. Its recorded pid is the only one stopped. The next
// start removes the copy it left, the job reads as stopped with the runs that finished, and those runs stay in the item's store.

const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'killedComparisonChild.ts');
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

let state: string;
let home: string;
let project: string;
let marker: string;
let previousState: string | undefined;
let previousHome: string | undefined;
let child: ChildProcess | undefined;

beforeEach(async () => {
  state = await mkdtemp(path.join(os.tmpdir(), 'cs-killed-state-'));
  home = await mkdtemp(path.join(os.tmpdir(), 'cs-killed-home-'));
  project = await mkdtemp(path.join(os.tmpdir(), 'cs-killed-project-'));
  marker = path.join(state, 'ready.flag');
  previousState = process.env.CODOPTIC_STATE_DIR;
  previousHome = process.env.HOME;
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.HOME = home;
  execFileSync('git', ['init', '-q'], { cwd: project });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: project });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: project });
  writeFileSync(path.join(project, 'a.txt'), 'a\n');
  execFileSync('git', ['add', 'a.txt'], { cwd: project });
  execFileSync('git', ['commit', '-q', '-m', 'start'], { cwd: project });
});

afterEach(async () => {
  // Only the child this test started, by its own pid, is stopped if the test failed before the kill.
  if (child && child.exitCode === null && child.signalCode === null && child.pid) process.kill(child.pid, 'SIGKILL');
  child = undefined;
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await rm(state, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  await rm(project, { recursive: true, force: true });
});

const copiesFolder = () => path.join(home, '.cache', 'codoptic', 'comparisons');
const copiesLeft = () => (existsSync(copiesFolder()) ? readdirSync(copiesFolder()) : []);

describe('E1 point 4: a comparison process killed with SIGKILL', () => {
  it('the next start removes the copy it left, and the job reads as stopped with its finished runs, which stay in the store', async () => {
    const compareId = 'killedjob42';
    // The child's own node process, started directly (no wrapper), so its recorded pid is the one that does the work.
    const started = spawn(process.execPath, ['--import', 'tsx', HELPER, state, home, project, compareId, marker], { cwd: REPO, stdio: ['ignore', 'ignore', 'pipe'] });
    child = started;
    const stderr: string[] = [];
    started.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk.toString()));
    const exited = new Promise<NodeJS.Signals | number | null>((resolve) => started.once('exit', (code, signal) => resolve(signal ?? code)));
    const recordedPid = started.pid;
    expect(recordedPid).toBeGreaterThan(0);

    // Wait for the event itself: the child says it is on its fourth run, which it never finishes.
    await vi.waitFor(() => expect(existsSync(marker), `child did not reach its fourth run: ${stderr.join('')}`).toBe(true), { timeout: 60_000, interval: 50 });
    expect(copiesLeft()).toHaveLength(1);

    process.kill(recordedPid!, 'SIGKILL');
    expect(await exited).toBe('SIGKILL');
    child = undefined;
    // The copy is still there: the process never reached its own cleanup.
    expect(copiesLeft()).toHaveLength(1);

    // The next start: fresh modules, no live work in this process.
    vi.resetModules();
    const fresh = await import('../copyLedger');
    const jobs = await import('../jobs');
    const { loadStore } = await import('../../../evals/store');
    expect(await fresh.sweepLeftCopiesOnce()).toBe(1);
    expect(copiesLeft()).toEqual([]);
    expect(await fresh.sweepLeftCopiesOnce()).toBe(0);

    const job = await jobs.readJob(compareId, new Set());
    expect(job).toMatchObject({ state: 'stopped', runsFinished: 3, runsPlanned: 30 });
    expect(job?.error).toMatch(/server stopped/);

    const store = await loadStore('code-space:skill:killed');
    expect(store.records).toHaveLength(3);
    expect(store.records.every((record) => record.outcome === 'pass')).toBe(true);
  }, 120_000);
});
