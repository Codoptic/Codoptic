import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isExcludedPath, projectFingerprint } from '../fingerprint';

const made: string[] = [];
const folder = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-fingerprint-'));
  made.push(dir);
  return dir;
};
const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd });
const write = (root: string, rel: string, body: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), body);
};

function repo(): string {
  const root = folder();
  git(root, 'init', '-q');
  write(root, '.gitignore', 'build/\n.env.local\n');
  write(root, 'src/a.ts', 'export const a = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'init');
  return root;
}

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('projectFingerprint', () => {
  it('is the same while nothing changes', async () => {
    const root = repo();
    expect(await projectFingerprint(root)).toBe(await projectFingerprint(root));
  });

  it('changes when a tracked file is edited', async () => {
    const root = repo();
    const before = await projectFingerprint(root);
    write(root, 'src/a.ts', 'export const a = 2;\n');
    expect(await projectFingerprint(root)).not.toBe(before);
  });

  it('changes when an untracked, not-ignored file is added or a tracked file is deleted', async () => {
    const root = repo();
    const before = await projectFingerprint(root);
    write(root, 'src/new.ts', 'export {};\n');
    const afterAdd = await projectFingerprint(root);
    expect(afterAdd).not.toBe(before);
    unlinkSync(path.join(root, 'src/a.ts'));
    expect(await projectFingerprint(root)).not.toBe(afterAdd);
  });

  it('ignores git-ignored files, the agent state folder and build output', async () => {
    const root = repo();
    const before = await projectFingerprint(root);
    write(root, 'build/out.js', 'x');
    write(root, '.env.local', 'SECRET=1');
    write(root, '.agent/runs/1.json', '{}');
    write(root, 'dist/bundle.js', 'x');
    write(root, 'packages/app/.next/cache.bin', 'x');
    expect(await projectFingerprint(root)).toBe(before);
  });

  it('works outside a git repository and skips the excluded folders there too', async () => {
    const root = folder();
    write(root, 'notes.md', 'one');
    const before = await projectFingerprint(root);
    write(root, 'node_modules/pkg/index.js', 'x');
    expect(await projectFingerprint(root)).toBe(before);
    write(root, 'notes.md', 'two');
    expect(await projectFingerprint(root)).not.toBe(before);
  });

  it('recognises the excluded segments at any depth', () => {
    expect(isExcludedPath('.agent/x.json')).toBe(true);
    expect(isExcludedPath('apps/web/.next/x')).toBe(true);
    expect(isExcludedPath('src/index.ts')).toBe(false);
  });
});
