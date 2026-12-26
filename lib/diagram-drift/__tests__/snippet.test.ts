import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSnippet } from '../snippet';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codoptic-snippet-'));
  mkdirSync(join(root, 'lib'));
  writeFileSync(join(root, 'lib/a.ts'), ['one', 'two', 'export class Store {}', 'four', 'five'].join('\n'));
  writeFileSync(join(root, 'credentials.json'), '{"token":"x"}\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('readSnippet', () => {
  it('returns the node line with one line either side, numbered, and marks the node line', async () => {
    const snippet = await readSnippet(root, 'lib/a.ts:3');
    expect(snippet?.path).toBe('lib/a.ts');
    expect(snippet?.lines.map((l) => [l.number, l.text, l.current])).toEqual([
      [2, 'two', false],
      [3, 'export class Store {}', true],
      [4, 'four', false],
    ]);
  });

  it('clamps at the start and end of the file', async () => {
    expect((await readSnippet(root, 'lib/a.ts:1'))?.lines.map((l) => l.number)).toEqual([1, 2]);
    expect((await readSnippet(root, 'lib/a.ts:5'))?.lines.map((l) => l.number)).toEqual([4, 5]);
  });

  it('refuses a line past the end of the file, a file that is missing, and a secret-looking file', async () => {
    expect(await readSnippet(root, 'lib/a.ts:99')).toBeNull();
    expect(await readSnippet(root, 'lib/missing.ts:1')).toBeNull();
    expect(await readSnippet(root, 'credentials.json:1')).toBeNull();
  });

  it('refuses a path that leaves the repository', async () => {
    expect(await readSnippet(root, '../outside.ts:1')).toBeNull();
  });
});
