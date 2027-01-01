// @vitest-environment node
/**
 * Second attack, part B: Keep it and Update, on open, expired, ended and someone else's links, with two Keep its at once.
 * Runs the real owner path (shareDesign, refreshLink, stopLink) with a temporary state folder. Run 3 times.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { refreshLink, shareDesign, stopLink } from '../owner';
import { linkFolder, listLinks, openLink } from '../store';

const SCRATCH = path.join(process.env.ATTACK_SCRATCH ?? os.tmpdir(), 'b');
const state = process.env.CODOPTIC_STATE_DIR ?? '';
const LOG: string[] = [];
const el = (id: string, over: Partial<DesignElement> = {}): DesignElement => ({ id, tag: 'div', style: {}, children: [], ...over } as DesignElement);
// Two words the check takes out: white text on a white board (same colour as what is behind it).
const HIDDEN_X = 'SECRETKEEPXWORD';
const HIDDEN_Y = 'SECRETKEEPYWORD';

function writeDesign(id: string): void {
  const dir = path.join(state, 'designs', id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const root = el('root', {
    style: { background: '#ffffff' },
    children: [
      el('ok', { tag: 'p', children: [{ text: 'Visible heading' }] }),
      el('x', { style: { background: '#ffffff', color: '#ffffff' }, children: [{ text: HIDDEN_X }] }),
      el('y', { style: { background: '#ffffff', color: '#ffffff' }, children: [{ text: HIDDEN_Y }] }),
    ],
  });
  const design = { format: 1, id, title: 'Plan', revision: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], createdAt: 1, updatedAt: 1, states: {}, boards: [{ id: 'boardA', name: 'Board', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root }], assets: {} } as unknown as Design;
  writeFileSync(path.join(dir, 'design.json'), JSON.stringify(design));
}

const linksFile = () => path.join(state, 'share', 'links.json');
function setExpiry(linkId: string, at: number): void {
  const records = JSON.parse(readFileSync(linksFile(), 'utf8')) as Record<string, { expiresAt: number | null }>;
  records[linkId]!.expiresAt = at;
  writeFileSync(linksFile(), JSON.stringify(records));
}
const snapOf = (linkId: string) => path.join(linkFolder(linkId), 'snapshot.json');
const copyHas = (linkId: string, word: string) => existsSync(snapOf(linkId)) && readFileSync(snapOf(linkId), 'utf8').includes(word);

async function fresh(run: number, tag: string) {
  const design = `${run}${tag}`.repeat(16).slice(0, 16);
  writeDesign(design);
  const made = await shareDesign(design, ['boardA'], '7d');
  if (!made.ok) throw new Error(`share failed: ${made.message}`);
  const keyX = made.removedTexts.find((t) => t.text.includes(HIDDEN_X))?.key;
  const keyY = made.removedTexts.find((t) => t.text.includes(HIDDEN_Y))?.key;
  return { design, link: made.link, key: made.key, keyX, keyY, removed: made.removedTexts.length };
}

describe('second attack B: Keep it and Update', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}: two Keep its at once both stick`, async () => {
      expect(state.startsWith((process.env.ATTACK_SCRATCH ?? os.tmpdir()))).toBe(true);
      const f = await fresh(run, '1');
      expect(f.keyX && f.keyY).toBeTruthy();
      const [a, b] = await Promise.all([refreshLink(f.design, f.link.id, { keep: f.keyX! }), refreshLink(f.design, f.link.id, { keep: f.keyY! })]);
      const kept = listLinks(f.design).find((l) => l.id === f.link.id)?.kept ?? [];
      const outcome = `answers ok=${a.ok},${b.ok}; kept list has X=${kept.includes(f.keyX!)} Y=${kept.includes(f.keyY!)}; copy shows X=${copyHas(f.link.id, HIDDEN_X)} Y=${copyHas(f.link.id, HIDDEN_Y)}`;
      LOG.push(`B1 run ${run} (two Keep its at once): ${outcome}`);
      expect(kept.includes(f.keyX!) && kept.includes(f.keyY!)).toBe(true);
      expect(copyHas(f.link.id, HIDDEN_X) && copyHas(f.link.id, HIDDEN_Y)).toBe(true);
    }, 180_000);

    it(`run ${run}: control, Keep X then Keep Y in turn both stick`, async () => {
      const f = await fresh(run, '2');
      await refreshLink(f.design, f.link.id, { keep: f.keyX! });
      await refreshLink(f.design, f.link.id, { keep: f.keyY! });
      const kept = listLinks(f.design).find((l) => l.id === f.link.id)?.kept ?? [];
      LOG.push(`B2 run ${run} (control, in turn): kept X=${kept.includes(f.keyX!)} Y=${kept.includes(f.keyY!)}`);
      expect(kept.includes(f.keyX!) && kept.includes(f.keyY!)).toBe(true);
    }, 180_000);

    it(`run ${run}: Update on an EXPIRED link does not write its copy back`, async () => {
      const f = await fresh(run, '3');
      expect(existsSync(snapOf(f.link.id))).toBe(true);
      setExpiry(f.link.id, Date.now() - 60_000);
      const before = openLink(f.link.id, f.key);
      const done = await refreshLink(f.design, f.link.id, { confirm: true });
      const after = existsSync(snapOf(f.link.id));
      const visitor = openLink(f.link.id, f.key);
      LOG.push(`B3 run ${run} (Update on expired): visitor open before=${before !== null} ; Update answer ok=${done.ok}${done.ok ? '' : ' ' + (done as { message: string }).message}; copy file back on disk=${after}; visitor open after=${visitor !== null}`);
      expect(done.ok).toBe(false);
      expect(after).toBe(false);
    }, 180_000);

    it(`run ${run}: Keep it on an EXPIRED link does not write its copy back`, async () => {
      const f = await fresh(run, '4');
      setExpiry(f.link.id, Date.now() - 60_000);
      const done = await refreshLink(f.design, f.link.id, { keep: f.keyX! });
      const after = existsSync(snapOf(f.link.id));
      LOG.push(`B4 run ${run} (Keep it on expired): answer ok=${done.ok}; copy file back on disk=${after}; copy shows X=${copyHas(f.link.id, HIDDEN_X)}`);
      expect(done.ok).toBe(false);
      expect(after).toBe(false);
    }, 180_000);

    it(`run ${run}: control, Update and Keep it on an ENDED link are refused`, async () => {
      const f = await fresh(run, '5');
      stopLink(f.design, f.link.id);
      const u = await refreshLink(f.design, f.link.id, { confirm: true });
      const k = await refreshLink(f.design, f.link.id, { keep: f.keyX! });
      LOG.push(`B5 run ${run} (control, ended): update ok=${u.ok}; keep ok=${k.ok}; copy on disk=${existsSync(snapOf(f.link.id))}`);
      expect(u.ok).toBe(false);
      expect(k.ok).toBe(false);
    }, 180_000);

    it(`run ${run}: control, Update with another design's id is refused`, async () => {
      const f = await fresh(run, '6');
      const other = await fresh(run, '7');
      const u = await refreshLink(other.design, f.link.id, { confirm: true });
      LOG.push(`B6 run ${run} (control, other design's link): ok=${u.ok}`);
      expect(u.ok).toBe(false);
    }, 180_000);

    it(`run ${run}: folder and links file rights after create and Update`, async () => {
      const f = await fresh(run, '8');
      await refreshLink(f.design, f.link.id, { confirm: true });
      const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);
      const modes = `links.json ${mode(linksFile())}; share folder ${mode(path.join(state, 'share'))}; link folder ${mode(linkFolder(f.link.id))}; snapshot ${mode(snapOf(f.link.id))}`;
      const text = readFileSync(linksFile(), 'utf8');
      LOG.push(`B7 run ${run} (rights): ${modes}; links.json holds removed-text words in clear: ${text.includes(HIDDEN_X)}; links.json holds the key in clear: ${text.includes(f.key)}`);
      expect(mode(linksFile())).toBe('600');
    }, 180_000);
  }
});

afterAll(() => {
  mkdirSync(SCRATCH, { recursive: true });
  writeFileSync(path.join(SCRATCH, 'second-keep-update.results.txt'), LOG.join('\n') + '\n');
});
