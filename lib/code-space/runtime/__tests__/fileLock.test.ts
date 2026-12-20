import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withFileLock } from '../fileLock';

// QA pass 2, search F1 and F3: two processes sharing one state folder lost updates and wrote duplicate sequence numbers.
// One lock file around each read-modify-write fixes both. These tests cover the lock itself.

let dir: string;
let target: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'filelock-'));
  target = path.join(dir, 'state', 'thing.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const exists = (file: string) => stat(file).then(() => true, () => false);

describe('withFileLock', () => {
  it('runs one body at a time, however many callers arrive together', async () => {
    let inside = 0;
    let overlap = false;
    let total = 0;
    await Promise.all(
      Array.from({ length: 40 }, () =>
        withFileLock(target, async () => {
          inside += 1;
          if (inside > 1) overlap = true;
          const before = total;
          await new Promise((resolve) => setTimeout(resolve, 1));
          total = before + 1;
          inside -= 1;
        }),
      ),
    );
    expect(overlap).toBe(false);
    expect(total).toBe(40);
  });

  it('creates the folder, returns the body result, and removes the lock afterwards, even when the body throws', async () => {
    expect(await withFileLock(target, async () => 7)).toBe(7);
    expect(await exists(`${target}.lock`)).toBe(false);
    await expect(withFileLock(target, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await exists(`${target}.lock`)).toBe(false);
  });

  it('breaks a lock left by a process that no longer exists, at once', async () => {
    await withFileLock(target, async () => undefined);
    await writeFile(`${target}.lock`, '999999999:deadbeef');
    const started = Date.now();
    expect(await withFileLock(target, async () => 'ran')).toBe('ran');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('waits for a live holder, and gives up with a clear error at the deadline', async () => {
    await withFileLock(target, async () => undefined);
    await writeFile(`${target}.lock`, `${process.pid}:livehold`);
    await expect(withFileLock(target, async () => 'never', { timeoutMs: 150, staleMs: 60_000 })).rejects.toThrow(/lock/i);
    // The holder's lock was not removed by the caller that gave up.
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(`${process.pid}:livehold`);
  });

  it('breaks a lock that has not been touched for the stale time, even if its process is alive', async () => {
    await withFileLock(target, async () => undefined);
    await writeFile(`${target}.lock`, `${process.pid}:stuck`);
    const old = new Date(Date.now() - 120_000);
    const { utimes } = await import('node:fs/promises');
    await utimes(`${target}.lock`, old, old);
    expect(await withFileLock(target, async () => 'ran', { staleMs: 30_000 })).toBe('ran');
  });

  it('does not remove a lock that now belongs to someone else when the body ends', async () => {
    await withFileLock(target, async () => {
      // The lock was judged stale and taken over while this body was still running.
      await writeFile(`${target}.lock`, `${process.pid}:someone-else`);
    });
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(`${process.pid}:someone-else`);
  });

  // A lock file that exists but holds nothing yet is a lock being created: `writeFile` with `wx` makes the empty file first and
  // writes the owner second. Under load a second process saw that gap, read no pid, called the lock stale and removed it, and both
  // ran their body at once (a mission update lost: 119 of 120 in the two-process test).
  it('does not take over a lock that has just been created and is still empty', async () => {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(`${target}.lock`, '');
    let ran = false;
    await expect(withFileLock(target, async () => { ran = true; }, { timeoutMs: 300 })).rejects.toThrow(/Could not get the lock/);
    expect(ran).toBe(false);
    expect(await exists(`${target}.lock`)).toBe(true);
  });

  it('does take over an empty lock once it has gone untouched for the stale time (a creator that died before writing)', async () => {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(`${target}.lock`, '');
    await new Promise((resolve) => setTimeout(resolve, 80));
    await expect(withFileLock(target, async () => 'ran', { staleMs: 40, timeoutMs: 2000 })).resolves.toBe('ran');
  });

  it('never leaves a lock file that is visible without its owner written in it', async () => {
    // A watcher polls the lock path while many callers take and release it. Every file it sees must name an owner.
    let seenEmpty = 0;
    let watching = true;
    const watcher = (async () => {
      while (watching) {
        const content = await readFile(`${target}.lock`, 'utf8').catch(() => null);
        if (content === '') seenEmpty += 1;
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    await Promise.all(Array.from({ length: 60 }, () => withFileLock(target, async () => undefined)));
    watching = false;
    await watcher;
    expect(seenEmpty).toBe(0);
  });
});

