import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rebasePath } from '../inputCoercion';

// Audit L4: a real file outside the project is not redirected to a file of the same name inside it.

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-rebase-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('rebasePath (audit L4)', () => {
  it('does not redirect an absolute path that exists outside the project', () => {
    const root = path.join(dir, 'Codoptic');
    const outside = path.join(dir, 'Documents', 'Codoptic', 'notes.md');
    mkdirSync(path.dirname(outside), { recursive: true });
    mkdirSync(root, { recursive: true });
    writeFileSync(outside, 'a different notes file\n', 'utf8');
    expect(rebasePath(outside, root)).toBe(outside);
  });

  it('still maps a guessed project path that does not exist on this machine', () => {
    const root = path.join(dir, 'Codoptic');
    mkdirSync(root, { recursive: true });
    expect(rebasePath('/home/user/Codoptic/src/x.ts', root)).toBe('src/x.ts');
  });
});
