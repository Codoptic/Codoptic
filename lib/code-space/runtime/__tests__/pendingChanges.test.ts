import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { restorePendingChanges } from '../run/codeMode';
import type { LedgerEntry } from '../tools/context';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('restorePendingChanges (ask-user audit D3)', () => {
  it('reloads files a paused run changed, skipping ones now back to their original content', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'pending-'));
    writeFileSync(path.join(dir, 'edited.ts'), 'new');
    writeFileSync(path.join(dir, 'reverted.ts'), 'same');
    writeFileSync(path.join(dir, 'created.ts'), 'fresh');
    const ledger = new Map<string, LedgerEntry>();
    await restorePendingChanges(ledger, dir, [
      { path: 'edited.ts', beforeContent: 'old', existedBefore: true },
      { path: 'reverted.ts', beforeContent: 'same', existedBefore: true },
      { path: 'created.ts', beforeContent: '', existedBefore: false },
      { path: 'removed.ts', beforeContent: 'gone', existedBefore: true },
    ]);
    expect([...ledger.keys()].sort()).toEqual(['created.ts', 'edited.ts', 'removed.ts']);
    expect(ledger.get('edited.ts')).toMatchObject({ beforeContent: 'old', afterContent: 'new', deleted: false });
    expect(ledger.get('removed.ts')).toMatchObject({ deleted: true });
  });
});

describe('restorePendingChanges with unreadable files', () => {
  it('does not record an existing binary file as deleted', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'pending-bin-'));
    writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([0, 1, 0, 2]));
    const ledger = new Map<string, LedgerEntry>();
    await restorePendingChanges(ledger, dir, [{ path: 'blob.bin', beforeContent: 'text', existedBefore: true }]);
    expect(ledger.has('blob.bin')).toBe(false);
  });
});
