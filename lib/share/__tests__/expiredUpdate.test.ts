// @vitest-environment node
/**
 * V11 point 1: Update and Keep it on an expired link are refused with 410 and write nothing. The copy is made from a design on
 * disk, with Chromium drawing the boards, so this test needs Playwright's Chromium.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refreshLink, shareDesign } from '../owner';
import { createLink, linkFolder, updateLink } from '../store';
import type { ShareSnapshot } from '../snapshot';

const DESIGN = 'd3'.repeat(8);
let state: string;

function design() {
  const children = [{ id: 'v', tag: 'p', style: {}, children: [{ text: 'Spring menu' }] }];
  return {
    format: 1, id: DESIGN, title: 'Menu', revision: 1, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], states: {}, assets: {},
    boards: [{ id: 'bA', name: 'Spring menu', page: 'p', kind: 'screen', x: 0, y: 0, w: 300, h: 300, root: { id: 'root', tag: 'div', style: {}, children } }],
  };
}

/** Sets a link's expiry to the past, in the owner-only store, as time would. */
function expire(linkId: string): void {
  const file = path.join(state, 'share', 'links.json');
  const records = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { expiresAt: number | null }>;
  records[linkId]!.expiresAt = Date.now() - 60_000;
  writeFileSync(file, JSON.stringify(records));
}

const snap = (revision: number): ShareSnapshot => ({ format: 1, title: 'Plan', revision, createdAt: 0, css: '', boards: [{ id: 'b1', name: 'One', kind: 'screen', w: 10, h: 10, html: '<p>new</p>', play: {} }], states: [] });

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-expired-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), JSON.stringify(design()));
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('Update and Keep it on an expired link', () => {
  it('refuses Update and Keep it with 410 and the same words, and writes no copy and no record', async () => {
    const made = await shareDesign(DESIGN, ['bA'], '7d');
    if (!made.ok) throw new Error(made.message);
    const linkId = made.link.id;
    expire(linkId);
    const recordsBefore = readFileSync(path.join(state, 'share', 'links.json'), 'utf8');
    const copyBefore = readFileSync(path.join(linkFolder(linkId), 'snapshot.json'), 'utf8').length;
    const update = await refreshLink(DESIGN, linkId, { confirm: true });
    const keep = await refreshLink(DESIGN, linkId, { keep: 'bA:9:000000000000' });
    const plain = await refreshLink(DESIGN, linkId);
    for (const answer of [update, keep, plain]) expect(answer).toEqual({ ok: false, status: 410, message: 'This link has expired. Make a new one.' });
    expect(readFileSync(path.join(state, 'share', 'links.json'), 'utf8')).toBe(recordsBefore);
    expect(existsSync(path.join(linkFolder(linkId), 'snapshot.json'))).toBe(false);
    expect(copyBefore).toBeGreaterThan(0);
  });

  it('updateLink itself writes nothing to an expired link, so a link that expired during the copy is not rewritten', () => {
    const { record } = createLink({ designId: DESIGN, snapshot: snap(1), expiry: '7d', now: 0 });
    // Expiry 7 days after time zero: long past.
    const copyBefore = readFileSync(path.join(linkFolder(record.id), 'snapshot.json'), 'utf8');
    expect(updateLink(record.id, snap(2))).toBeNull();
    expect(readFileSync(path.join(linkFolder(record.id), 'snapshot.json'), 'utf8')).toBe(copyBefore);
    expect(JSON.parse(readFileSync(path.join(state, 'share', 'links.json'), 'utf8'))[record.id].revision).toBe(1);
  });
});
