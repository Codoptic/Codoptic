import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ShareSnapshot } from '../snapshot';
import { commentsByDesign, createLink, endLink, linkFolder, listLinks, setCommentsOff, storeComment } from '../store';
import { shareCommentNeeds } from '../needs';

const DESIGN = 'c'.repeat(16);
let state: string;

function snap(title = 'Spring menu'): ShareSnapshot {
  return { format: 1, title, revision: 1, createdAt: 0, css: '', boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 10, h: 10, html: '<p>hi</p>', play: {} }], states: [] };
}
function makeDesign(id: string, title: string): void {
  mkdirSync(path.join(state, 'designs', id), { recursive: true });
  writeFileSync(path.join(state, 'designs', id, 'design.json'), JSON.stringify({ id, title }));
}
const comment = (n: number, at = 1000) => ({ id: n.toString(16).padStart(16, '0'), text: `note ${n}`, name: 'Visitor', at, board: 'b1' });

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-owner-'));
  process.env.CODOPTIC_STATE_DIR = state;
  makeDesign(DESIGN, 'Spring menu');
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('closing comments on a link', () => {
  it('refuses a comment while closed, writes nothing, and takes comments again when allowed', () => {
    const { record } = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 1000 });
    expect(storeComment(record.id, comment(1))).toBe('ok');
    expect(setCommentsOff(record.id, true)).toBe(true);
    expect(listLinks(DESIGN)[0]!.commentsOff).toBe(true);
    const before = readFileSync(path.join(linkFolder(record.id), 'comments.jsonl'), 'utf8');
    expect(storeComment(record.id, comment(2))).toBe('closed');
    expect(readFileSync(path.join(linkFolder(record.id), 'comments.jsonl'), 'utf8')).toBe(before);
    expect(setCommentsOff(record.id, false)).toBe(true);
    expect(storeComment(record.id, comment(3))).toBe('ok');
  });

  it('does not close comments on a link that is already stopped', () => {
    const { record } = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 1000 });
    endLink(record.id, 2000);
    expect(setCommentsOff(record.id, true)).toBe(false);
  });
});

describe('comments waiting for the person', () => {
  it('counts comments per design over its open links only', () => {
    const a = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 1000 }).record;
    const b = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 1000 }).record;
    storeComment(a.id, comment(1, 5000));
    storeComment(a.id, comment(2, 6000));
    storeComment(b.id, comment(3, 7000));
    expect(commentsByDesign(8000)).toEqual([{ designId: DESIGN, title: 'Spring menu', count: 3, at: 7000 }]);
    endLink(b.id, 8000);
    expect(commentsByDesign(8000)[0]!.count).toBe(2);
  });

  it('makes one grouped line for Needs you, with the plain words', () => {
    makeDesign('d'.repeat(16), '');
    const a = createLink({ designId: DESIGN, snapshot: snap(), expiry: 'never', now: 1000 }).record;
    storeComment(a.id, comment(1, 5000));
    storeComment(a.id, comment(2, 5100));
    storeComment(a.id, comment(3, 5200));
    const items = shareCommentNeeds(6000);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: `share-comments:${DESIGN}`, what: '3 comments on Spring menu', group: 'ready', kind: 'share_comments', dismissable: true, who: 'Shared link' });
    storeComment(a.id, comment(4, 5300));
    expect(shareCommentNeeds(6000)[0]!.what).toBe('4 comments on Spring menu');
    expect(shareCommentNeeds(6000)[0]!.at).toBe(5300);
  });

  it('says one comment in the singular and uses a plain name when the design has none', () => {
    makeDesign('e'.repeat(16), '   ');
    const a = createLink({ designId: 'e'.repeat(16), snapshot: snap('   '), expiry: 'never', now: 1000 }).record;
    storeComment(a.id, comment(1, 5000));
    expect(shareCommentNeeds(6000)[0]!.what).toBe('1 comment on Untitled design');
  });
});
