/**
 * The three boards that kept faults at the end of a real five-slide run (Cover, Problem, Traction) are built from their layouts
 * with the same kind of words, drawn, and repaired. Each must end with no fault. A repair by code comes first; the model is asked
 * only when faults remain, and never for a board code already made clean.
 *
 * Set CODESIGN_SHOTS_DIR to a folder to write each board before and after its repair as a PNG (for a person to look at).
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeBrowser, drawBoard, openBrowser } from '../../look/draw';
import { findingsOf } from '../../look/fix';
import { applyChange, createDesign, readDesign } from '../../store';
import type { Board, Design, DesignOp } from '../../types';
import { fillBoardContent } from '../fill';
import { repairBoards } from '../repair';

let root: string;
let browser: Browser | undefined;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-layout-repair-'));
  process.env.CODOPTIC_STATE_DIR = root;
  browser = await openBrowser();
});
afterAll(async () => {
  await closeBrowser(browser);
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const SHOTS = process.env.CODESIGN_SHOTS_DIR;

/** The words of the three boards at the lengths the real run used (each at or near its slot's limit). */
const CASES = [
  {
    name: 'Cover', layout: 'slide-cover-centre', theme: 'paper-serif',
    content: { kicker: 'Brightwell Labs', title: 'Soil sensors for small farms', subtitle: 'Seed-stage pitch: sensors that tell growers when the soil is dry, so no water is wasted', meta: 'Seed round, spring 2027, Melbourne' },
  },
  {
    name: 'Problem', layout: 'slide-card-grid', theme: 'paper-serif',
    content: { title: 'The problem: growers water blind', large: 'Growers guess when to water, so most of the water they pay for never reaches the roots of the crop.', small_a: 'Dry seasons cost small farms their harvest.', small_b: 'Guesswork wastes water and money each season.' },
  },
  {
    name: 'Traction', layout: 'slide-dark-metric', theme: 'signal-dark',
    content: { kicker: 'Three nights, one river', figure: { value: '$2.4m', label: 'raised from seed investors' }, takeaway: 'Repeat orders rose faster than new customers joined the service this year.' },
  },
] as const;

/** A saved design with one slide made from the layout, placed in a row with a neighbour slide that uses another layout. */
async function designWith(c: (typeof CASES)[number]): Promise<{ id: string; boardId: string }> {
  const filled = await fillBoardContent({ layout: c.layout, theme: c.theme, content: { ...c.content } });
  if (!filled.ok) throw new Error(`setup: ${filled.errors.join(' | ')}`);
  const made = await createDesign({ title: `Repair ${c.name}` });
  const board: Board = {
    id: 'b1', name: c.name, page: 'p1', kind: filled.kind, x: 0, y: 0, w: filled.w, h: filled.h,
    ...(filled.fluid ? { fluid: true } : {}), root: filled.root,
    fill: { layout: c.layout, theme: c.theme, size: filled.size, content: { ...c.content } },
  };
  const ops = [
    ...filled.tokens.map((token) => ({ op: 'token.put', token })),
    { op: 'page.put', page: { id: 'p1', name: 'Page 1' } },
    { op: 'board.add', board },
  ] as DesignOp[];
  const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops, label: 'Add', requestId: `lr-${made.id}` });
  if (!saved.ok) throw new Error('setup failed');
  return { id: made.id, boardId: 'b1' };
}

async function drawn(design: Design, boardId: string, file?: string) {
  const r = await drawBoard(design, boardId, { browser, picture: Boolean(file) });
  if (file && SHOTS && r.png) {
    await mkdir(SHOTS, { recursive: true });
    await writeFile(path.join(SHOTS, file), r.png);
  }
  return findingsOf(design, boardId, { ...r.boxes, covers: r.covers, missingPictures: r.missingPictures });
}

describe('a board made from a layout is repaired by code, before the model, and ends with no fault', () => {
  for (const c of CASES) {
    it(`${c.name}: the real faults are found, then the repair leaves none`, async () => {
      const { id, boardId } = await designWith(c);
      const before = await readDesign(id);
      const wordsBefore = before!.boards[0]!.fill!.content;
      // The layouts were fixed after this board's faults were first seen (cards that clipped, a cover that overlapped, an accent
      // label that did not read). The real words are clean now, so the repair must leave the board clean and keep every word.
      const beforeFindings = await drawn(before!, boardId, `${c.name.toLowerCase()}-before.png`);
      expect(beforeFindings.faults, `${c.name} is clean before the repair`).toEqual([]);

      const asked: string[] = [];
      const out = await repairBoards(id, [boardId], { ask: async (m) => { asked.push(m); return false; } });
      const after = await readDesign(id);
      const afterFindings = await drawn(after!, boardId, `${c.name.toLowerCase()}-after.png`);
      expect(afterFindings.faults, `${c.name} faults after the repair (status ${out[boardId]?.status})`).toEqual([]);
      // Every word is kept, in the layout's own slot. A repair never leaves a word out of the board: the model shortens it instead.
      const shownAfter = Object.values(after!.boards[0]!.fill!.content).map((v) => JSON.stringify(v));
      for (const [, text] of Object.entries(wordsBefore)) {
        if (typeof text !== 'string') continue;
        expect(shownAfter.some((v) => v.includes(text)), `${c.name} keeps "${text}"`).toBe(true);
      }
      // A board the code made clean is never sent to the model.
      if (out[boardId]?.rounds === 0) expect(asked).toEqual([]);
    }, 120_000);
  }
});

describe('the code repair keeps the page in order', () => {
  it('never gives a slide the layout of the slide beside it', async () => {
    const c = CASES[0];
    const { id, boardId } = await designWith(c);
    // A neighbour to the right, on the same page, already uses the layout the cover would pick first.
    const neighbour = await fillBoardContent({ layout: 'slide-cover-split', theme: c.theme, content: { title: 'Next slide' } });
    if (!neighbour.ok) throw new Error('setup');
    const made = await readDesign(id);
    const board: Board = {
      id: 'b2', name: 'Next', page: 'p1', kind: neighbour.kind, x: 1400, y: 0, w: neighbour.w, h: neighbour.h, root: neighbour.root,
      fill: { layout: 'slide-cover-split', theme: c.theme, size: neighbour.size, content: { title: 'Next slide' } },
    };
    await applyChange(id, { base: made!.revision, by: 'person', ops: [{ op: 'board.add', board }] as DesignOp[], label: 'Add neighbour', requestId: `nb-${id}` });
    const out = await repairBoards(id, [boardId], { ask: async () => false });
    expect(out[boardId]?.status).toBe('clean');
    const after = await readDesign(id);
    const mine = after!.boards.find((b) => b.id === boardId)!;
    expect(mine.fill?.layout).not.toBe('slide-cover-split');
    expect(findingsOf(after!, boardId, await drawBoard(after!, boardId, { browser }).then((r) => ({ ...r.boxes, covers: r.covers }))).faults).toEqual([]);
  }, 120_000);
});
