// @vitest-environment node
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordCopy, sweepLeftCopiesOnce } from '../copyLedger';

// Point 6: a comparison copy that a crash left behind is removed at the next start, by its recorded name only. The copies are now
// folders of their own (throwawayCopy.ts), so the sweep must remove a folder entry. Without the sweep the folder stays.

let state: string;
let previousState: string | undefined;
let crashed: string;
let unrecorded: string;

beforeAll(() => {
  previousState = process.env.CODOPTIC_STATE_DIR;
  state = mkdtempSync(path.join(os.tmpdir(), 'sweep-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  crashed = mkdtempSync(path.join(os.tmpdir(), 'codoptic-eval-crashed-'));
  unrecorded = mkdtempSync(path.join(os.tmpdir(), 'codoptic-eval-unrecorded-'));
  writeFileSync(path.join(crashed, 'partial.txt'), 'left behind by a crash\n');
  writeFileSync(path.join(unrecorded, 'kept.txt'), 'not in the ledger, so not ours to remove\n');
});

afterAll(() => {
  if (previousState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousState;
  rmSync(state, { recursive: true, force: true });
  rmSync(crashed, { recursive: true, force: true });
  rmSync(unrecorded, { recursive: true, force: true });
});

describe('point 6: the sweep removes a crashed folder copy, and only that', () => {
  it('after a crash, the next start removes the recorded folder and leaves an unrecorded one alone', async () => {
    // The crash: the copy was recorded and its removal never ran, so the entry stayed in the ledger.
    await recordCopy({ kind: 'folder', path: crashed });
    expect(existsSync(crashed)).toBe(true);
    const removed = await sweepLeftCopiesOnce();
    expect(removed).toBe(1);
    expect(existsSync(crashed)).toBe(false);
    expect(existsSync(unrecorded)).toBe(true);
  });
});
