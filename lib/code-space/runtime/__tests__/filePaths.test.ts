import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isRealPathInside, resolveCodeSpaceChild } from '../filePaths';

// The path guard blocks /var (macOS tmpdir), so the fixture lives under the repo like toolExecutor's.
const root = mkdtempSync(path.join(process.cwd(), '.tmp-file-paths-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(path.join(root, 'src'));
writeFileSync(path.join(root, 'src', 'a.ts'), 'x');

describe('resolveCodeSpaceChild', () => {
  it.each(['src/..', './.', 'src/../', '.', ''])('refuses root target %j for mutations', (rel) => {
    const out = resolveCodeSpaceChild(root, rel, { allowRoot: false });
    expect(out.ok).toBe(false);
  });

  it('still lets reads list the root', () => {
    const out = resolveCodeSpaceChild(root, '');
    expect(out.ok).toBe(true);
  });

  it('derives rel from the resolved path, not the raw input', () => {
    const out = resolveCodeSpaceChild(root, 'src/./a.ts', { allowRoot: false });
    expect(out.ok && out.rel).toBe('src/a.ts');
  });

  it('refuses escapes', () => {
    expect(resolveCodeSpaceChild(root, '../etc/passwd').ok).toBe(false);
  });
});

describe('isRealPathInside', () => {
  it('accepts real children and missing files under real dirs', async () => {
    expect(await isRealPathInside(root, path.join(root, 'src', 'a.ts'))).toBe(true);
    expect(await isRealPathInside(root, path.join(root, 'src', 'new', 'b.ts'))).toBe(true);
  });

  it('refuses a symlink that leaves the root', async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), 'codoptic-out-'));
    try {
      symlinkSync(outside, path.join(root, 'link'));
      expect(await isRealPathInside(root, path.join(root, 'link', 'x.ts'))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
