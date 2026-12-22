import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureSnapshot, snapshotGitDir } from '../snapshots/shadowGit';

// QA pass 2 QA2-9: every prompt hashed the whole tree again, 1.5 to 1.8 s for 20,000 files, because each capture built a
// temporary index with no memory of the last one. A persistent index lets git's stat cache skip files that did not change.

const stateBefore = process.env.CODOPTIC_STATE_DIR;
let root: string;
let state: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'snap-index-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'snap-index-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  if (stateBefore === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = stateBefore;
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

async function files(count: number, folders = 10): Promise<void> {
  for (let d = 0; d < folders; d += 1) {
    await mkdir(path.join(root, `d${d}`), { recursive: true });
    await Promise.all(Array.from({ length: count / folders }, (_, f) => writeFile(path.join(root, `d${d}`, `f${f}.ts`), `export const v${d}_${f} = ${d * f};\n`)));
  }
}
const names = (tree: string) => execFileSync('git', ['--git-dir', snapshotGitDir(root), 'ls-tree', '-r', '--name-only', tree], { encoding: 'utf8' }).split('\n').filter(Boolean);
async function capture(label: string) {
  const result = await captureSnapshot(root, { label });
  if (!result.ok) throw new Error(result.reason);
  return result.snapshot;
}

describe('a capture after another is correct and quick', () => {
  it('gives the same tree when nothing changed, and a new one when a file did', async () => {
    await files(200);
    const first = await capture('a');
    const second = await capture('b');
    expect(second.tree).toBe(first.tree);
    await writeFile(path.join(root, 'd0', 'f0.ts'), 'export const changed = true;\n');
    const third = await capture('c');
    expect(third.tree).not.toBe(first.tree);
    expect(names(third.tree)).toHaveLength(200);
  });

  it('drops a file that was deleted, one that is now a folder, and one the exclude list now covers', async () => {
    await files(40);
    await capture('a');
    await rm(path.join(root, 'd1', 'f1.ts'));
    await rm(path.join(root, 'd2', 'f2.ts'));
    await mkdir(path.join(root, 'd2', 'f2.ts'));
    await writeFile(path.join(root, 'd2', 'f2.ts', 'inner.ts'), 'x\n');
    await writeFile(path.join(root, 'd3', '.env'), 'SECRET=1\n');
    const next = await capture('b');
    const listed = names(next.tree);
    expect(listed).not.toContain('d1/f1.ts');
    expect(listed).not.toContain('d2/f2.ts');
    expect(listed).toContain('d2/f2.ts/inner.ts');
    expect(listed).not.toContain('d3/.env');
  });

  it('recovers from a damaged persistent index by rebuilding it', async () => {
    await files(50);
    const first = await capture('a');
    await writeFile(path.join(snapshotGitDir(root), 'index.persist'), 'not an index');
    const second = await capture('b');
    expect(second.tree).toBe(first.tree);
    const third = await capture('c');
    expect(third.tree).toBe(first.tree);
  });

  it('uses a temporary index when another process holds the persistent one, and leaves that lock alone', async () => {
    await files(50);
    await capture('a');
    const lock = path.join(snapshotGitDir(root), 'index.persist.lock');
    await writeFile(lock, '');
    await writeFile(path.join(root, 'd0', 'extra.ts'), 'x\n');
    const next = await capture('b');
    expect(names(next.tree)).toContain('d0/extra.ts');
    const { access } = await import('node:fs/promises');
    await expect(access(lock)).resolves.toBeUndefined();
  });

  it('captures 20,000 files again in well under a second (it took 1.5 s)', async () => {
    await files(20_000, 200);
    const started = performance.now();
    await capture('cold');
    const cold = performance.now() - started;
    const warmStart = performance.now();
    await capture('warm');
    const warm = performance.now() - warmStart;
    console.log(`snapshot capture of 20,000 files: cold ${Math.round(cold)} ms, warm ${Math.round(warm)} ms`);
    // Measured against the cold capture on the same machine, so a busy machine (other work at load 65) does not fail it,
    // while a warm capture that rescans everything (no index: about the cold time) still does.
    expect(warm).toBeLessThan(Math.max(700, cold * 0.5));
  }, 120_000);
});
