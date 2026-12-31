import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import type { Board, Design, DesignElement, DesignNode, Finding } from '../../types';
import { closeBrowser, drawBoard, openBrowser } from '../draw';
import { lookAndFix } from '../fix';
import { checkDesign } from '../../checks';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });
const txt = (text: string): DesignNode => ({ text });

function design(root: DesignElement, kind: Board['kind'] = 'screen', w = 390, h = 844): Design {
  const board: Board = { id: 'b1', name: 'Home', page: 'p1', kind, x: 0, y: 0, w, h, root };
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [board], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}

let browser: Browser | undefined;
beforeAll(async () => {
  browser = await openBrowser();
}, 60_000);
afterAll(async () => {
  await closeBrowser(browser);
});

describe('drawBoard in a real headless browser', () => {
  it('measures every element with a box, its words and its type size, relative to the board', async () => {
    const d = design(el('b1-root', 'div', [
      el('title', 'h1', [txt('Welcome back')], { style: { color: '#111111', 'font-size': '28px', 'margin': '0', 'padding-left': '24px' } }),
    ], { style: { background: '#ffffff' } }));
    const { boxes } = await drawBoard(d, 'b1', { browser });
    const title = boxes.boxes.title;
    expect(title).toBeDefined();
    expect(title?.size).toBeCloseTo(28, 0);
    expect(title?.colour).toBe('rgb(17, 17, 17)');
    expect(title?.x).toBeGreaterThanOrEqual(0);
    expect(title?.x).toBeLessThan(40);
  }, 60_000);

  it('finds words that do not fit their box, through the scroll width the browser reports', async () => {
    const d = design(el('b1-root', 'div', [
      el('wide', 'h1', [txt('A heading that is far too long for its box')], { style: { color: '#111111', 'font-size': '28px', width: '120px', 'white-space': 'nowrap', margin: '0' } }),
    ], { style: { background: '#ffffff' } }));
    const { boxes } = await drawBoard(d, 'b1', { browser });
    const wide = boxes.boxes.wide;
    expect(wide).toBeDefined();
    expect(wide!.scrollW).toBeGreaterThan(wide!.w + 20);
  }, 60_000);

  it('leaves out a hidden element, so it is not checked as if it were drawn', async () => {
    const d = design(el('b1-root', 'div', [
      el('shown', 'p', [txt('Shown')], { style: { color: '#111111', margin: '0' } }),
      el('gone', 'p', [txt('Hidden row')], { style: { color: '#111111', margin: '0', display: 'none' } }),
    ], { style: { background: '#ffffff' } }));
    const { boxes } = await drawBoard(d, 'b1', { browser });
    expect(boxes.boxes.shown).toBeDefined();
    expect(boxes.boxes.gone).toBeUndefined();
  }, 60_000);

  it('reports the family that was drawn: an installed one by name, a missing one as the system fallback', async () => {
    // Which families a computer has differs (Georgia is on the Mac, not on Linux), so several serif families are offered and the
    // first one this browser draws is the one checked. The made-up family must always be the system fallback.
    const offered = ['Georgia', 'Times New Roman', 'Liberation Serif', 'DejaVu Serif', 'Times'];
    const d = design(el('b1-root', 'div', [
      ...offered.map((family, i) => el(`have${i}`, 'p', [txt('Installed')], { style: { color: '#111111', 'font-family': family, margin: '0' } })),
      el('lack', 'p', [txt('Missing')], { style: { color: '#111111', 'font-family': 'Zzyzx Not A Font, sans-serif', margin: '0' } }),
    ], { style: { background: '#ffffff' } }));
    const { boxes } = await drawBoard(d, 'b1', { browser });
    const drawn = offered.map((_, i) => boxes.boxes[`have${i}`]?.font).find((font) => font !== undefined && font !== 'system fallback');
    expect(drawn).toBeDefined();
    expect(offered).toContain(drawn!.replace(/["']/g, ''));
    expect(boxes.boxes.lack?.font).toBe('system fallback');
  }, 60_000);

  it('makes a PNG of the board at its own size, for the model to look at', async () => {
    const d = design(el('b1-root', 'div', [el('t', 'p', [txt('Hi')], { style: { color: '#111111', margin: '0' } })], { style: { background: '#ffffff' } }));
    const { png } = await drawBoard(d, 'b1', { browser, picture: true });
    expect(png).toBeDefined();
    expect(png!.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  }, 60_000);
});

describe('lookAndFix', () => {
  const badTitle = (): Design => design(el('b1-root', 'div', [
    el('wide', 'h1', [txt('A heading that is far too long for its box')], { style: { color: '#111111', 'font-size': '28px', width: '120px', 'white-space': 'nowrap', margin: '0' } }),
    // A low board, so the one heading fills it and only its width is at fault.
  ], { style: { background: '#ffffff' } }), 'screen', 390, 60);

  it('stops as clean once the agent fixes the board, and says how many rounds it took', async () => {
    let current = badTitle();
    let asks = 0;
    const result = await lookAndFix({
      read: () => current,
      draw: (d) => drawBoard(d, 'b1', { browser }).then((r) => ({ ...r.boxes, covers: r.covers })),
      askAgent: async ({ faults }) => {
        asks++;
        expect(faults.length).toBeGreaterThan(0);
        current = design(el('b1-root', 'div', [el('wide', 'h1', [txt('Short')], { style: { color: '#111111', 'font-size': '28px', margin: '0', padding: '14px 24px' } })], { style: { background: '#ffffff' } }), 'screen', 390, 60);
        return { changed: true };
      },
    }, 'b1');
    expect(result.status).toBe('clean');
    expect(asks).toBe(1);
    expect(result.faults).toEqual([]);
  }, 60_000);

  it('takes back a round that does not lower the faults, so a no-gain change does not run three rounds', async () => {
    // Changed: the agent claims a change but makes no gain. The round is taken back and the loop stops at once.
    const current = badTitle();
    let asks = 0;
    let reverts = 0;
    const result = await lookAndFix({
      read: () => current,
      draw: (d) => drawBoard(d, 'b1', { browser }).then((r) => ({ ...r.boxes, covers: r.covers })),
      askAgent: async () => {
        asks++;
        return { changed: true };
      },
      revert: async () => {
        reverts++;
      },
    }, 'b1');
    expect(asks).toBe(1);
    expect(reverts).toBe(1);
    expect(result.status).toBe('reverted');
    expect(result.reason).toMatch(/did not go down/);
    expect(result.faults.some((f: Finding) => f.rule === 'overflow')).toBe(true);
  }, 60_000);


  it('stops at once when the agent makes no change, rather than looping', async () => {
    const result = await lookAndFix({
      read: () => badTitle(),
      draw: (d) => drawBoard(d, 'b1', { browser }).then((r) => ({ ...r.boxes, covers: r.covers })),
      askAgent: async () => ({ changed: false }),
    }, 'b1');
    expect(result.status).toBe('no-change');
    expect(result.rounds).toBe(1);
  }, 60_000);
});

describe('text covered by a shape, from the browser hit test', () => {
  it('reports the shape drawn on top of a heading, and not a shape drawn under it', async () => {
    const top = el('plate', 'div', [], { style: { position: 'absolute', left: '0px', top: '0px', width: '200px', height: '60px', background: '#222222' } });
    const under = el('under', 'div', [], { style: { position: 'absolute', left: '0px', top: '100px', width: '200px', height: '60px', background: '#eeeeee' } });
    const heading = el('title', 'h1', [txt('Hello there')], { style: { position: 'absolute', left: '0px', top: '0px', margin: '0', 'font-size': '24px' } });
    // The heading is drawn before `plate`, so the plate covers it; `under` is drawn first and sits below nothing.
    const d = design(el('b1-root', 'div', [under, heading, top], { style: { position: 'relative', width: '200px', height: '200px' } }), 'screen', 200, 200);
    const drawn = await drawBoard(d, 'b1', { browser });
    expect(drawn.covers.title).toEqual(['plate']);
    expect(drawn.covers.under).toBeUndefined();
    const findings = checkDesign({ design: d, measured: [drawn.boxes], covers: { b1: drawn.covers } });
    expect(findings).toContainEqual(expect.objectContaining({ rule: 'covered', level: 'fault', element: 'title' }));
  }, 60_000);
});

