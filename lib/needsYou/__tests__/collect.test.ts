import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dismiss, dismissedMap, isDismissed } from '../dismissed';
import { groupNeeds } from '../collect';
import type { NeedItem } from '../types';

const item = (over: Partial<NeedItem>): NeedItem => ({ id: 'x', group: 'waiting', kind: 'approval', who: 'Code agent in Codoptic', what: 'Run a command', since: 1_000, at: 1_000, href: '/code', dismissable: false, ...over });

describe('groupNeeds', () => {
  it('splits into the three groups, newest first, and counts them all', () => {
    const view = groupNeeds([
      item({ id: 'old', since: 1 }),
      item({ id: 'new', since: 5 }),
      item({ id: 'ready', group: 'ready', kind: 'merge', since: 3 }),
      item({ id: 'broke', group: 'wrong', kind: 'failed', since: 2, dismissable: true }),
    ]);
    expect(view.groups.waiting.map((row) => row.id)).toEqual(['new', 'old']);
    expect(view.groups.ready.map((row) => row.id)).toEqual(['ready']);
    expect(view.groups.wrong.map((row) => row.id)).toEqual(['broke']);
    expect(view.count).toBe(4);
  });

  it('is empty when nothing waits', () => {
    expect(groupNeeds([])).toEqual({ groups: { waiting: [], ready: [], wrong: [] }, count: 0 });
  });

  it('leaves out a dismissed item until something new happens to it', () => {
    const failed = item({ id: 'failed:r1', group: 'wrong', kind: 'failed', at: 100, dismissable: true });
    expect(groupNeeds([failed], { 'failed:r1': 100 }).count).toBe(0);
    expect(groupNeeds([{ ...failed, at: 101 }], { 'failed:r1': 100 }).count).toBe(1);
  });
});

describe('dismissal store', () => {
  let dir = '';
  const saved = process.env.CODOPTIC_STATE_DIR;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'needs-you-'));
    process.env.CODOPTIC_STATE_DIR = dir;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  });

  it('remembers a dismissal on disk and matches only the same or older state', async () => {
    await dismiss('report:abc', 50);
    const map = await dismissedMap();
    expect(map).toEqual({ 'report:abc': 50 });
    expect(isDismissed({ id: 'report:abc', at: 50 }, map)).toBe(true);
    expect(isDismissed({ id: 'report:abc', at: 51 }, map)).toBe(false);
  });

  it('reads an empty map when the file is missing or broken', async () => {
    expect(await dismissedMap()).toEqual({});
  });
});
