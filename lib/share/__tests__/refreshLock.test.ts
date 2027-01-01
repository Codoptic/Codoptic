// @vitest-environment node
/**
 * V11 point 6: two Keep its at once both stay, and an Update with an End at the same time ends the link with no copy left.
 * The copy is made from a design on disk, with Chromium drawing the boards, so these tests need Playwright's Chromium.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { refreshLink, shareDesign, stopLink } from '../owner';
import { linkFolder, listLinks } from '../store';

const DESIGN = 'e5'.repeat(8);
let state: string;

function design() {
  const text = (id: string, value: string, hidden: boolean) => ({ id, tag: 'p', style: hidden ? { color: 'rgba(0,0,0,0)' } : {}, children: [{ text: value }] });
  return {
    format: 1, id: DESIGN, title: 'Menu', revision: 1, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], states: {}, assets: {},
    boards: [{ id: 'bA', name: 'Menu', page: 'p', kind: 'screen', x: 0, y: 0, w: 300, h: 300, root: { id: 'root', tag: 'div', style: {}, children: [text('v', 'Spring menu', false), text('x', 'SECRET_X', true), text('y', 'SECRET_Y', true)] } }],
  };
}

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-lock-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), JSON.stringify(design()));
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

describe('Keep it and Update at the same time', () => {
  it('two Keep its at once keep both texts', async () => {
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error(made.message);
    const keyX = made.removedTexts.find((t) => t.text.includes('SECRET_X'))!.key;
    const keyY = made.removedTexts.find((t) => t.text.includes('SECRET_Y'))!.key;
    const [a, b] = await Promise.all([refreshLink(DESIGN, made.link.id, { keep: keyX }), refreshLink(DESIGN, made.link.id, { keep: keyY })]);
    expect(a.ok && b.ok).toBe(true);
    const link = listLinks(DESIGN).find((l) => l.id === made.link.id)!;
    expect(link.kept).toEqual(expect.arrayContaining([keyX, keyY]));
    expect(link.left?.removed.map((t) => t.text).join(' ')).not.toContain('SECRET_X');
  });

  it('an Update and an End at the same time: the link ends and no copy is left on disk', async () => {
    const made = await shareDesign(DESIGN, ['bA'], 'never');
    if (!made.ok) throw new Error(made.message);
    const update = refreshLink(DESIGN, made.link.id, { confirm: true });
    const ended = stopLink(DESIGN, made.link.id);
    await update;
    expect(ended).toBe(true);
    expect(existsSync(path.join(linkFolder(made.link.id), 'snapshot.json'))).toBe(false);
    expect(listLinks(DESIGN).find((l) => l.id === made.link.id)?.endedAt).not.toBeNull();
  });
});
