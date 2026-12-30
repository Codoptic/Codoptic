// @vitest-environment node
/**
 * File writes that did not work: the usual slips (a full path, a different name for the path or the text) are understood or
 * say exactly what to do, and three of the same kind in a row tell the model the cause and what to do instead.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TicTool } from '../tool';
import { workTools } from '../tools/work';
import { FailureStreak, failureKind } from '../toolFailures';
import { useStateDir } from './adversary-harness';

useStateDir();
let folder = '';
beforeEach(async () => { folder = await mkdtemp(path.join(os.tmpdir(), 'tic-writes-')); });
afterEach(async () => { await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const tool = (name: string): TicTool => workTools({ folder }).find((item) => item.spec.name === name)!;
const ctx = { ticId: 'tic_writes', via: 'phone' as const };

describe('the usual slips in a write are understood', () => {
  it('the name of the path and of the text may be the usual other names', async () => {
    const result = await tool('file_write').run({ file_path: 'trial/ledgers/ledger-01.txt', contents: 'Month: January\nTotal: $10.00' }, ctx);
    expect(result.failed).toBeFalsy();
    expect(await readFile(path.join(folder, 'trial/ledgers/ledger-01.txt'), 'utf8')).toContain('Month: January');
  });

  it('a full path is refused with the way to write it instead', async () => {
    const result = await tool('file_write').run({ path: '/trial/ledgers/ledger-01.txt', content: 'x' }, ctx);
    expect(result.failed).toBe(true);
    expect(result.text).toContain('trial/ledgers/ledger-01.txt');
    expect(result.text).toContain('no leading slash');
  });

  it('a missing path or text says which field is missing', async () => {
    const noPath = await tool('file_write').run({ content: 'x' }, ctx);
    expect(noPath.text).toContain('path');
    const noText = await tool('file_write').run({ path: 'a.txt' }, ctx);
    expect(noText.text).toContain('content');
  });
});

describe('three of the same failure in a row say what to do', () => {
  it('the failure kind is the same for the same slip, whatever the name', () => {
    expect(failureKind('file_write', 'Use a path inside your Tic folder, not a full path.')).toBe(failureKind('file_write', 'Use a path inside your Tic folder, not a full path.'));
    expect(failureKind('file_write', 'Use a path inside your Tic folder, not a full path.')).not.toBe(failureKind('file_write', 'Content must be text of at most 1000000 characters.'));
  });

  it('the third failure of one kind in a row carries the cause and the fix; a success starts the count again', () => {
    const streak = new FailureStreak();
    const slip = 'Use a path inside your Tic folder, not a full path.';
    expect(streak.note('file_write', slip)).toBeUndefined();
    expect(streak.note('file_write', slip)).toBeUndefined();
    const hint = streak.note('file_write', slip);
    expect(hint).toContain('Three writes in a row');
    expect(hint).toContain('no leading slash');
    streak.success('file_write');
    expect(streak.note('file_write', slip)).toBeUndefined();
  });
});
