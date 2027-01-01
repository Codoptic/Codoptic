import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { restoreFromTrash, trashDesign } from '@/lib/codesign/store';
import { createLink, openLink } from '../store';
import type { ShareSnapshot } from '../snapshot';

const DESIGN = 'c3c3c3c3c3c3c3c3';
let state: string;
const snap: ShareSnapshot = { format: 1, title: 'Plan', revision: 1, createdAt: 0, css: '', boards: [], states: [] };

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-trash-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('moving a design to trash ends its links', () => {
  it('a trashed design’s link stops working, and restoring the design does not revive it', async () => {
    const made = createLink({ designId: DESIGN, snapshot: snap, expiry: 'never', chosen: [] });
    expect(openLink(made.record.id, made.key)).not.toBeNull();
    expect(await trashDesign(DESIGN)).toBe(true);
    expect(openLink(made.record.id, made.key)).toBeNull();
    expect(await restoreFromTrash(DESIGN)).toBe(true);
    expect(openLink(made.record.id, made.key)).toBeNull();
  });
});
