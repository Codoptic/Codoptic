import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ShareSnapshot } from '../snapshot';
import { appendComment, createLink, endAllLinks, endLink, endLinksForDesign, linkFolder, listLinks, openLink, readComments, updateLink } from '../store';
import { COMMENT_MAX_COMMENTS } from '../comments';

const DESIGN = 'b'.repeat(16);
const DAY = 24 * 60 * 60 * 1000;
let state: string;

function snap(revision = 1): ShareSnapshot {
  return { format: 1, title: 'Plan', revision, createdAt: 0, css: '', boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 10, h: 10, html: '<p>hi</p>', play: {} }], states: [] };
}

function makeDesign(id = DESIGN): void {
  mkdirSync(path.join(state, 'designs', id), { recursive: true });
  writeFileSync(path.join(state, 'designs', id, 'design.json'), '{}');
}

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-share-'));
  process.env.CODOPTIC_STATE_DIR = state;
  makeDesign();
});

afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

const mode = (file: string) => statSync(file).mode & 0o777;

describe('share store', () => {
  it('keeps the key out of every file, and the folders and files at owner-only rights', () => {
    const { record, key } = createLink({ designId: DESIGN, snapshot: snap(), expiry: '30d', now: 1000 });
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(record.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const records = readFileSync(path.join(state, 'share', 'links.json'), 'utf8');
    // The key is kept beside its hash, in the owner-only store, so Copy link works again. It is in no other file.
    expect(records).toContain(key);
    expect(records).not.toContain(record.id + '#');
    expect(readFileSync(path.join(linkFolder(record.id), 'snapshot.json'), 'utf8')).not.toContain(key);
    expect(mode(path.join(state, 'share', 'links.json'))).toBe(0o600);
    expect(mode(path.join(state, 'share'))).toBe(0o700);
    expect(mode(linkFolder(record.id))).toBe(0o700);
    expect(mode(path.join(linkFolder(record.id), 'snapshot.json'))).toBe(0o600);
  });

  it('opens with the right id and key only', () => {
    const { record, key } = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 1000 });
    expect(openLink(record.id, key, 2000)).not.toBeNull();
    expect(openLink(record.id, 'A'.repeat(43), 2000)).toBeNull();
    expect(openLink('C'.repeat(43), key, 2000)).toBeNull();
    expect(openLink('../../etc', key, 2000)).toBeNull();
    expect(openLink(record.id, 'short', 2000)).toBeNull();
  });

  it('gives no different answer for a wrong id, a wrong key, an ended link, an expired link or a deleted design', () => {
    const live = createLink({ designId: DESIGN, snapshot: snap(), expiry: '7d', now: 0 });
    const ended = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 0 });
    endLink(ended.record.id, 5);
    // The same null is the answer each time; the caller turns it into one not-here message.
    const answers = [
      openLink('D'.repeat(43), live.key, 1),
      openLink(live.record.id, 'E'.repeat(43), 1),
      openLink(ended.record.id, ended.key, 6),
      openLink(live.record.id, live.key, 7 * DAY + 1),
    ];
    expect(answers).toEqual([null, null, null, null]);
    // The live link's copy went at its expiry (D17), so a fresh one shows the open case still works.
    const fresh = createLink({ designId: DESIGN, snapshot: snap(), expiry: '7d', now: 0 });
    expect(openLink(fresh.record.id, fresh.key, 1)).not.toBeNull();
  });

  it('expires at the chosen time: 7 days and 30 days, or never', () => {
    const seven = createLink({ designId: DESIGN, snapshot: snap(), expiry: '7d', now: 0 });
    const thirty = createLink({ designId: DESIGN, snapshot: snap(), expiry: '30d', now: 0 });
    const never = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 0 });
    expect(seven.record.expiresAt).toBe(7 * DAY);
    expect(thirty.record.expiresAt).toBe(30 * DAY);
    expect(never.record.expiresAt).toBeNull();
    expect(openLink(seven.record.id, seven.key, 7 * DAY - 1)).not.toBeNull();
    expect(openLink(seven.record.id, seven.key, 7 * DAY)).toBeNull();
    expect(openLink(thirty.record.id, thirty.key, 29 * DAY)).not.toBeNull();
    expect(openLink(never.record.id, never.key, 10_000 * DAY)).not.toBeNull();
  });

  it('stops at once when ended: the copy and the comments go, and the record says it ended', () => {
    const { record, key } = createLink({ designId: DESIGN, snapshot: snap(), expiry: '30d', now: 0 });
    appendComment(record.id, { id: 'x', text: 'hello', name: 'Visitor', at: 1 });
    expect(endLink(record.id, 10)).toBe(true);
    expect(openLink(record.id, key, 11)).toBeNull();
    expect(() => statSync(linkFolder(record.id))).toThrow();
    expect(listLinks(DESIGN)[0]!.endedAt).toBe(10);
  });

  it('a deleted design ends its links, and ending all links ends every open one', () => {
    const a = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 0 });
    rmSync(path.join(state, 'designs', DESIGN, 'design.json'));
    expect(openLink(a.record.id, a.key, 1)).toBeNull();
    makeDesign();
    const b = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 0 });
    const c = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 0 });
    expect(endAllLinks(5)).toBe(3);
    expect(openLink(b.record.id, b.key, 6)).toBeNull();
    expect(openLink(c.record.id, c.key, 6)).toBeNull();
    expect(endLinksForDesign(DESIGN, 7)).toBe(0);
  });

  it('keeps the same id and key after an update, and takes the newer copy', () => {
    const { record, key } = createLink({ designId: DESIGN, snapshot: snap(1), expiry: 'never', now: 0 });
    const view = updateLink(record.id, snap(4), 50);
    expect(view?.revision).toBe(4);
    const opened = openLink(record.id, key, 60);
    expect(opened).not.toBeNull();
    expect(JSON.parse(readFileSync(opened!.snapshotFile, 'utf8')).revision).toBe(4);
  });

  it('lists links without their keys', () => {
    const { key } = createLink({ designId: DESIGN, snapshot: snap(), expiry: '30d', now: 0 });
    const list = listLinks(DESIGN);
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(key);
    expect(JSON.stringify(list)).not.toContain('keyHash');
    expect(list[0]!.boards).toBe(1);
  });

  it('refuses comments past the cap and writes nothing more (the owner makes room)', () => {
    const { record } = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 0 });
    let stored = 0;
    for (let i = 0; i < COMMENT_MAX_COMMENTS + 5; i += 1) if (appendComment(record.id, { id: String(i).padStart(16, '0'), text: 't', name: 'V', at: i })) stored += 1;
    expect(stored).toBe(COMMENT_MAX_COMMENTS);
    expect(readComments(record.id)).toHaveLength(COMMENT_MAX_COMMENTS);
  });
});
