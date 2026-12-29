import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { safeReadTextFile } from '@/lib/code-space/runtime/repoMap';

let root: string;
let outside: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'codoptic-link-root-'));
  outside = mkdtempSync(path.join(os.tmpdir(), 'codoptic-link-outside-'));
  writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-CONTENT\n');
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src', 'ok.ts'), 'export const ok = 1;\n');
  symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'src', 'leak.ts'));
  symlinkSync(outside, path.join(root, 'linked'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('the reviewers read files through the same guard', () => {
  it('reads a file inside the project', async () => {
    expect(await safeReadTextFile(root, 'src/ok.ts')).toContain('ok = 1');
  });

  it('does not read a link that leads out of the project', async () => {
    expect(await safeReadTextFile(root, 'src/leak.ts')).toBeNull();
  });

  it('does not read a file through a folder link that leads out of the project', async () => {
    expect(await safeReadTextFile(root, 'linked/secret.txt')).toBeNull();
  });
});
