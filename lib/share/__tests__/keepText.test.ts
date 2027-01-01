// @vitest-environment node
/**
 * Keep it and Update on a private link (V11 point 3 and 4). The copy is made from a design on disk, with Chromium drawing the
 * boards, so these tests need Playwright's Chromium.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refreshLink, shareDesign } from '../owner';
import { listLinks, openLink, readSnapshotFile } from '../store';

const DESIGN = 'c7'.repeat(8);
let state: string;

type Node = { id: string; tag: string; style: Record<string, string>; children: Array<Node | { text: string }> };

function design(texts: Array<{ id: string; text: string; hidden?: boolean }>, revision = 1) {
  const children: Node[] = texts.map((t) => ({ id: t.id, tag: 'p', style: (t.hidden ? { color: 'rgba(0,0,0,0)' } : {}) as Record<string, string>, children: [{ text: t.text }] }));
  return {
    format: 1, id: DESIGN, title: 'Menu', revision, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], states: {}, assets: {},
    boards: [{ id: 'bA', name: 'Spring menu', page: 'p', kind: 'screen', x: 0, y: 0, w: 300, h: 300, root: { id: 'root', tag: 'div', style: {}, children } }],
  };
}

function writeDesign(value: ReturnType<typeof design>) {
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), JSON.stringify(value));
}

/** The copy a visitor would open, as text. */
function copyOf(linkId: string, key: string): string {
  const opened = openLink(linkId, key);
  if (!opened) throw new Error('the link did not open');
  return readSnapshotFile(opened.snapshotFile);
}

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-keep-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('Keep it on the same link', () => {
  it('puts a left-out text back in the copy of the same link, with the same address and key', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan', hidden: true }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.removedTexts.map((t) => t.text)).toEqual(['Secret plan']);
    expect(copyOf(made.link.id, made.key)).not.toContain('Secret plan');

    const kept = made.removedTexts[0]!.key;
    const again = await refreshLink(DESIGN, made.link.id, { keep: kept });
    expect(again.ok).toBe(true);
    if (!again.ok || !('link' in again)) return;
    expect(again.link.id).toBe(made.link.id);
    expect(copyOf(made.link.id, made.key)).toContain('Secret plan');
    expect(listLinks(DESIGN).filter((l) => l.endedAt === null)).toHaveLength(1);
  });

  it('a kept text stays kept when Update runs later with no choice made', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan', hidden: true }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error('not made');
    const key = made.removedTexts[0]!.key;
    await refreshLink(DESIGN, made.link.id, { keep: key });
    writeDesign(design([{ id: 'v', text: 'Spring menu 2' }, { id: 'h', text: 'Secret plan', hidden: true }], 2));
    const later = await refreshLink(DESIGN, made.link.id);
    expect(later.ok).toBe(true);
    expect(copyOf(made.link.id, made.key)).toContain('Secret plan');
    expect(listLinks(DESIGN)[0]!.kept).toEqual([key]);
  });

  it('a kept text stays kept when other texts are added above it, hidden or not', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan', hidden: true }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error('not made');
    await refreshLink(DESIGN, made.link.id, { keep: made.removedTexts[0]!.key });
    writeDesign(design([{ id: 'n', text: 'New heading' }, { id: 'n2', text: 'Another note', hidden: true }, { id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan', hidden: true }], 2));
    const later = await refreshLink(DESIGN, made.link.id, { confirm: true });
    expect(later.ok).toBe(true);
    const text = copyOf(made.link.id, made.key);
    expect(text).toContain('Secret plan');
    expect(text).not.toContain('Another note');
    expect(listLinks(DESIGN)[0]!.left!.removed.map((t) => t.text)).toEqual(['Another note']);
  });

  it('the same words twice are two texts: keeping one leaves the other out', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan', hidden: true }, { id: 'h2', text: 'Secret plan', hidden: true }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error('not made');
    expect(new Set(made.removedTexts.map((t) => t.key)).size).toBe(2);
    await refreshLink(DESIGN, made.link.id, { keep: made.removedTexts[0]!.key });
    expect(copyOf(made.link.id, made.key).split('Secret plan')).toHaveLength(2);
  });

  it('a kept text that is changed in the design is forgotten, and is not applied to other words', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan', hidden: true }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error('not made');
    await refreshLink(DESIGN, made.link.id, { keep: made.removedTexts[0]!.key });
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan v2', hidden: true }], 2));
    const changed = await refreshLink(DESIGN, made.link.id, { confirm: true });
    expect(changed.ok).toBe(true);
    const text = copyOf(made.link.id, made.key);
    expect(text).not.toContain('Secret plan v2');
    expect(text).not.toContain('Secret plan');
    expect(listLinks(DESIGN)[0]!.kept).toEqual([]);
  });

  it('refuses a Keep it for a text that is not on this link\u2019s list', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'Secret plan', hidden: true }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error('not made');
    const refused = await refreshLink(DESIGN, made.link.id, { keep: 'bA:9:000000000000' });
    expect(refused.ok).toBe(false);
    expect(copyOf(made.link.id, made.key)).not.toContain('Secret plan');
  });
});

describe('Update says what it will leave out first', () => {
  it('asks, and does not replace the copy, when a text is newly left out', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error('not made');
    writeDesign(design([{ id: 'v', text: 'Spring menu' }, { id: 'h', text: 'New hidden note', hidden: true }], 2));
    const asked = await refreshLink(DESIGN, made.link.id);
    expect(asked.ok).toBe(true);
    if (!asked.ok || !('pending' in asked)) throw new Error('Update did not ask first');
    expect(asked.newlyLeftOut.map((t) => t.text)).toEqual(['New hidden note']);
    expect(copyOf(made.link.id, made.key)).not.toContain('New hidden note');
    expect(listLinks(DESIGN)[0]!.revision).toBe(1);

    const done = await refreshLink(DESIGN, made.link.id, { confirm: true });
    expect(done.ok).toBe(true);
    expect(listLinks(DESIGN)[0]!.revision).toBe(2);
  });

  it('just updates when nothing new is left out', async () => {
    writeDesign(design([{ id: 'v', text: 'Spring menu' }]));
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error('not made');
    writeDesign(design([{ id: 'v', text: 'Spring menu 2' }], 2));
    const done = await refreshLink(DESIGN, made.link.id);
    expect(done.ok && 'link' in done).toBe(true);
    expect(listLinks(DESIGN)[0]!.revision).toBe(2);
  });
});
