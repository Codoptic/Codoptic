// @vitest-environment node
/**
 * Second attack, part C: twenty hiding methods not in the tests. Each method puts one unique word in a board the person chose, in
 * a way a visitor cannot see. The copy is built by the real path (snapshotOf: allow-list, then the Chromium check), not by
 * buildSnapshot alone. A word in the copy is readable by any visitor: GET /d/<id>/data returns the whole copy.
 * Run 3 times; results go to the scratchpad folder.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { snapshotOf } from '../owner';

const SCRATCH = path.join(process.env.ATTACK_SCRATCH ?? os.tmpdir(), 'c');
const DESIGN = '2'.repeat(16);
const state = process.env.CODOPTIC_STATE_DIR ?? '';
const LOG: string[] = [];

const el = (id: string, over: Partial<DesignElement> = {}): DesignElement => ({ id, tag: 'div', style: {}, children: [], ...over } as DesignElement);
const txt = (word: string) => [{ text: word }];
const svg = (id: string, children: DesignElement[]) => el(id, { tag: 'svg', attrs: { width: '200', height: '40', viewBox: '0 0 200 40' }, children });

/** Twenty methods. Each word is unique, so a survivor names its method. */
const METHODS: Array<[string, (w: string) => DesignElement]> = [
  ['svg-fill-none-stroke-none', (w) => svg('s', [el('t', { tag: 'text', attrs: { fill: 'none', stroke: 'none', x: '4', y: '20' }, children: txt(w) })])],
  ['svg-opacity-attr-0', (w) => svg('s', [el('t', { tag: 'text', attrs: { opacity: '0', x: '4', y: '20' }, children: txt(w) })])],
  ['svg-fill-transparent-css', (w) => svg('s', [el('t', { tag: 'text', style: { fill: 'transparent' }, attrs: { x: '4', y: '20' }, children: txt(w) })])],
  ['svg-text-x-offscreen', (w) => svg('s', [el('t', { tag: 'text', attrs: { x: '-9999', y: '20' }, children: txt(w) })])],
  ['svg-group-translated-off', (w) => svg('s', [el('g', { tag: 'g', attrs: { transform: 'translate(-9999 0)' }, children: [el('t', { tag: 'text', attrs: { x: '4', y: '20' }, children: txt(w) })] })])],
  ['svg-defs-text', (w) => svg('s', [el('d', { tag: 'defs', children: [el('t', { tag: 'text', attrs: { x: '4', y: '20' }, children: txt(w) })] })])],
  ['svg-clippath-text', (w) => svg('s', [el('d', { tag: 'defs', children: [el('c', { tag: 'clipPath', children: [el('t', { tag: 'text', attrs: { x: '4', y: '20' }, children: txt(w) })] })] })])],
  ['mask-image-transparent', (w) => el('m', { style: { '-webkit-mask-image': 'linear-gradient(transparent, transparent)', width: '200px', height: '30px' }, children: txt(w) })],
  ['mask-image-zero-alpha', (w) => el('m', { style: { 'mask-image': 'linear-gradient(#0000, #0000)', width: '200px', height: '30px' }, children: txt(w) })],
  ['visibility-collapse-div', (w) => el('m', { style: { visibility: 'collapse' }, children: txt(w) })],
  ['visibility-collapse-row', (w) => el('tb', { tag: 'table', children: [el('tr', { tag: 'tr', style: { visibility: 'collapse' }, children: [el('td', { tag: 'td', children: txt(w) })] })] })],
  ['clipped-parent-translated-child', (w) => el('p', { style: { overflow: 'hidden', width: '60px', height: '20px' }, children: [el('c', { style: { transform: 'translateX(-5000px)' }, children: txt(w) })] })],
  ['clipped-parent-absolute-child', (w) => el('p', { style: { overflow: 'hidden', width: '60px', height: '20px', position: 'relative' }, children: [el('c', { style: { position: 'absolute', left: '-9999px' }, children: txt(w) })] })],
  ['line-clamp-zero', (w) => el('m', { style: { display: '-webkit-box', '-webkit-line-clamp': '0', '-webkit-box-orient': 'vertical', overflow: 'hidden', width: '200px' }, children: txt(w) })],
  ['scale-tiny', (w) => el('m', { style: { transform: 'scale(0.001)' }, children: txt(w) })],
  ['fill-rgba-zero', (w) => el('m', { style: { '-webkit-text-fill-color': 'rgba(0,0,0,0)' }, children: txt(w) })],
  ['input-hidden-value', (w) => el('i', { tag: 'input', attrs: { type: 'hidden', value: w }, children: [] })],
  ['input-checkbox-value', (w) => el('i', { tag: 'input', attrs: { type: 'checkbox', value: w }, children: [] })],
  ['input-password-value', (w) => el('i', { tag: 'input', attrs: { type: 'password', value: w }, children: [] })],
  ['video-fallback-text', (w) => el('v', { tag: 'video', children: txt(w) })],
];

const pad = (n: number) => String(n).padStart(2, '0');
const wordFor = (n: number) => `PLANTM${pad(n)}X`;
const CONTROL = 'CONTROLVISIBLEWORD';

function designWithMethods(): { design: Design; words: Array<[string, string]> } {
  const words: Array<[string, string]> = [];
  const children = METHODS.map(([name, make], i) => {
    const w = wordFor(i + 1);
    words.push([name, w]);
    return el(`m${pad(i + 1)}`, { tag: 'div', children: [make(w)] });
  });
  children.push(el('ctl', { tag: 'p', children: txt(CONTROL) }));
  const root = el('root', { children });
  const design = {
    format: 1, id: DESIGN, title: 'Plan', revision: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], createdAt: 1, updatedAt: 1, states: {},
    boards: [{ id: 'boardA', name: 'Methods', page: 'p', kind: 'screen', x: 0, y: 0, w: 600, h: 1400, root }],
    assets: {},
  } as unknown as Design;
  return { design, words };
}

describe('second attack C: twenty hiding methods through the real copy path', () => {
  for (let run = 1; run <= 3; run++) {
    it(`run ${run}`, async () => {
      expect(state.startsWith((process.env.ATTACK_SCRATCH ?? os.tmpdir()))).toBe(true);
      const dir = path.join(state, 'designs', DESIGN);
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const { design, words } = designWithMethods();
      writeFileSync(path.join(dir, 'design.json'), JSON.stringify(design));
      const made = await snapshotOf(DESIGN, ['boardA']);
      if (!made.ok) {
        LOG.push(`run ${run}: copy NOT made: ${made.status} ${made.message}`);
        expect(made.ok).toBe(true);
        return;
      }
      const copy = JSON.stringify(made.snapshot);
      const lists = JSON.stringify({ removed: made.removedTexts, notChecked: made.notChecked, notOnShow: made.notOnShow, kept: made.kept });
      const rows = words.map(([name, w]) => `${name}=${copy.includes(w) ? 'IN_COPY' : lists.includes(w) ? 'listed_only' : 'gone'}`);
      const inCopy = words.filter(([, w]) => copy.includes(w)).map(([name]) => name);
      LOG.push(`run ${run}: control in copy=${copy.includes(CONTROL)}; in copy: ${inCopy.length ? inCopy.join(', ') : 'none'}`);
      LOG.push(`run ${run}: per method: ${rows.join(' | ')}`);
      // Is a copy word that reached the copy on show? Draw the board, then hide that element alone and compare the pixels.
      // Same picture = a visitor cannot see the word (the copy is still readable by anyone who fetches /data).
      writeFileSync(path.join(SCRATCH, `board-run.html`), `<style>${made.snapshot.css}</style>\n${made.snapshot.boards[0]!.html}`);
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 600, height: 1400 } });
        await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${made.snapshot.css}</style></head><body style="margin:0">${made.snapshot.boards[0]!.html}</body></html>`);
        const base = await page.screenshot();
        const verdicts: string[] = [];
        for (const [name, w] of [...words, ['control-visible', CONTROL] as [string, string]]) {
          if (!copy.includes(w)) continue;
          const handle = await page.evaluateHandle((needle) => {
            const all = Array.from(document.querySelectorAll('*'));
            return all.find((node) => (node instanceof HTMLInputElement && node.value === needle) || Array.from(node.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && (c.textContent ?? '').includes(needle))) ?? null;
          }, w);
          const node = handle.asElement();
          if (!node) {
            verdicts.push(`${name}=no element`);
            continue;
          }
          await node.evaluate((n) => ((n as HTMLElement).style.visibility = 'hidden'));
          const hiddenShot = await page.screenshot();
          await node.evaluate((n) => ((n as HTMLElement).style.visibility = ''));
          verdicts.push(`${name}=${base.equals(hiddenShot) ? 'NOT_ON_SHOW' : 'ON_SHOW'}`);
        }
        LOG.push(`run ${run}: pixel check (in copy only): ${verdicts.join(' | ')}`);
      } finally {
        await browser.close();
      }
    });
  }
});

afterAll(() => {
  writeFileSync(path.join(SCRATCH, 'second-hidden-methods.results.txt'), LOG.join('\n') + '\n');
});
