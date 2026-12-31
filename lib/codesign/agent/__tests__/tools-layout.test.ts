import { describe, expect, it } from 'vitest';
import type { Board, ChangeRequest, ChangeResult, Design, DesignElement, DesignNode } from '../../types';
import { findLayout } from '../../layouts';
import { sampleContent } from '../../layouts/__tests__/samples';
import { boardFromFill, fillBoardContent } from '../fill';
import { TOOL_SPECS, runTool, type ToolPort } from '../tools';
import type { DesignPlan } from '../plan';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = [], extra: Partial<DesignElement> = {}): DesignElement => ({ id, tag, style: {}, children, ...extra });

function emptyDesign(boards: Board[] = []): Design {
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards, notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}

async function layoutBoard(id: string, layout: string, content: Record<string, unknown>, theme = 'paper-serif'): Promise<Board> {
  const r = await fillBoardContent({ layout, theme, content });
  if (!r.ok) throw new Error(`setup ${layout}: ${r.errors.join('; ')}`);
  return boardFromFill(r, { id, name: id, page: 'p1', x: 0, y: 0, record: { layout, theme, size: r.size, content } });
}

function port(d: Design, opts: { apply?: (req: ChangeRequest) => ChangeResult; buildPlan?: (plan: DesignPlan) => Promise<string> } = {}) {
  const requests: ChangeRequest[] = [];
  const plans: DesignPlan[] = [];
  let n = 0;
  const p: ToolPort = {
    read: () => d,
    apply: (req) => {
      requests.push(req);
      return opts.apply ? opts.apply(req) : { ok: true, revision: req.base + 1, applied: req.ops };
    },
    boardHtml: () => '',
    elementHtml: () => undefined,
    parseBoardHtml: () => ({ ok: false, error: 'not used' }),
    parseFragment: () => ({ ok: false, error: 'not used' }),
    measure: () => undefined,
    newId: () => `new${++n}`,
    buildPlan: opts.buildPlan
      ? async (plan) => { plans.push(plan); return opts.buildPlan!(plan); }
      : async (plan) => { plans.push(plan); return `Built ${plan.boards.length} boards.`; },
  };
  return { port: p, requests, plans };
}

describe('the layout tools are in the tool list, with short descriptions', () => {
  it('lists plan_design, fill_board and switch_layout, each under 4,000 characters', () => {
    for (const name of ['plan_design', 'fill_board', 'switch_layout']) {
      const spec = TOOL_SPECS.find((t) => t.name === name);
      expect(spec, name).toBeDefined();
      expect(spec!.description.length).toBeLessThan(4000);
    }
  });
});

describe('fill_board adds one board from a layout', () => {
  it('adds the board with its layout record, and the design holds the words', async () => {
    const d = emptyDesign();
    const layout = findLayout('slide-giant-word')!;
    const { port: p, requests } = port(d);
    const out = await runTool('fill_board', { name: 'Problem', layout: layout.id, content: sampleContent(layout, 'typical', false, false) }, p);
    expect(out.isError).toBeFalsy();
    expect(out.text).toMatch(/^Added new\d+ "Problem"/);
    const add = requests[0]!.ops.find((op) => op.op === 'board.add');
    expect(add && 'board' in add && add.board.fill?.layout).toBe(layout.id);
  });

  it('refuses a board with a missing slot, names the slot, and adds nothing', async () => {
    const d = emptyDesign();
    const { port: p, requests } = port(d);
    const out = await runTool('fill_board', { name: 'Problem', layout: 'slide-giant-word', content: {} }, p);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/is required/);
    expect(requests).toHaveLength(0);
  });

  it('refuses a second board with the name of a board already in the design, and adds nothing', async () => {
    const existing = await layoutBoard('b-problem', 'slide-giant-word', sampleContent(findLayout('slide-giant-word')!, 'typical', false, false));
    existing.name = 'Problem';
    const d = emptyDesign([existing]);
    const { port: p, requests } = port(d);
    const out = await runTool('fill_board', { name: 'Problem', layout: 'slide-giant-word', content: sampleContent(findLayout('slide-giant-word')!, 'typical', false, false) }, p);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/already has a board named "Problem"/);
    expect(requests).toHaveLength(0);
  });

  it('names the layouts it may use when the layout id is unknown', async () => {
    const { port: p } = port(emptyDesign());
    const out = await runTool('fill_board', { name: 'X', layout: 'slide-fancy', content: {} }, p);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/There is no layout "slide-fancy". Use one of:.*slide-giant-word/);
  });
});

describe('plan_design checks the plan, then hands the boards to the builder', () => {
  const plan = {
    kind: 'deck',
    title: 'Brightwell Labs',
    boards: [
      { name: 'Cover', purpose: 'Brightwell Labs raises $2.4m', layout: 'slide-cover-centre' },
      { name: 'Problem', purpose: 'Frost takes fruit before anyone sees it', layout: 'slide-giant-word' },
    ],
  };

  it('builds a plan with an unknown layout replaced by the nearest one, and says which board', async () => {
    const { port: p, plans } = port(emptyDesign());
    const out = await runTool('plan_design', { ...plan, boards: [{ ...plan.boards[0], layout: 'nope' }, plan.boards[1]] }, p);
    expect(out.isError).toBeFalsy();
    expect(out.text).toMatch(/Board 1: nope is not in the library, so .* is used/);
    expect(plans).toHaveLength(1);
  });

  it('builds a checked plan and returns the builder summary', async () => {
    const { port: p, plans } = port(emptyDesign());
    const out = await runTool('plan_design', plan, p);
    expect(out.isError).toBeFalsy();
    expect(out.text).toBe('Built 2 boards.');
    expect(plans[0]?.boards.map((b) => b.layout)).toEqual(['slide-cover-centre', 'slide-giant-word']);
  });
});

describe('switch_layout moves a board to another layout and keeps its words', () => {
  it('keeps the words of the board, and a hand edit made on the board', async () => {
    const layout = findLayout('slide-giant-word')!;
    const content = sampleContent(layout, 'typical', false, false);
    const board = await layoutBoard('b1', layout.id, content);
    // The person edits the statement by hand.
    const edited = structuredClone(board);
    const stack: DesignNode[] = [edited.root];
    while (stack.length) {
      const n = stack.shift()!;
      if (!('tag' in n)) continue;
      if (n.name === 'word') n.children = [{ text: 'Frost' }];
      stack.push(...n.children);
    }
    const d = emptyDesign([edited]);
    const { port: p, requests } = port(d);
    const out = await runTool('switch_layout', { board: 'b1', layout: 'slide-section' }, p);
    expect(out.isError, out.text).toBeFalsy();
    const add = requests[0]!.ops.find((op) => op.op === 'board.add');
    expect(add && 'board' in add && add.board.fill?.layout).toBe('slide-section');
    expect(add && 'board' in add && Object.values(add.board.fill?.content ?? {})).toContain('Frost');
  });

  it('says so, and changes nothing, for a board that was not made from a layout', async () => {
    const hand: Board = { id: 'b2', name: 'Hand', page: 'p1', kind: 'slide', x: 0, y: 0, w: 1280, h: 720, root: el('r', 'div', [{ text: 'Hi' }]) };
    const { port: p, requests } = port(emptyDesign([hand]));
    const out = await runTool('switch_layout', { board: 'b2', layout: 'slide-quote-initials' }, p);
    expect(out.isError).toBe(true);
    expect(out.text).toMatch(/not made from a layout/);
    expect(requests).toHaveLength(0);
  });
});

describe('a picture layout with no picture on it', () => {
  it('is drawn as its stand-in even when a picture could be made, and as itself with one', async () => {
    const words = { kicker: 'Harbourline Coffee', headline: 'Ember Roast' };
    const layoutUsed = async (d: Design, extra: Record<string, unknown> = {}) => {
      const { port: p, requests } = port(d);
      p.makePicture = async () => ({ error: 'not used' });
      const slots = findLayout('social-picture')!.slots;
      const content = Object.fromEntries(Object.entries(words).filter(([k]) => slots.some((s) => s.name === k)));
      const out = await runTool('fill_board', { name: 'Square', layout: 'social-picture', content: { ...sampleTexts('social-picture'), ...content, ...extra } }, p);
      expect(out.isError, out.text).toBeFalsy();
      const add = requests[0]!.ops.find((op) => op.op === 'board.add');
      return add?.op === 'board.add' ? add.board.fill?.layout : undefined;
    };
    expect(await layoutUsed(emptyDesign())).toBe('social-announce');
    const held = { ...emptyDesign(), assets: { cup: { id: 'cup', name: 'cup.png', type: 'image/png', w: 800, h: 800 } } } as unknown as Design;
    expect(await layoutUsed(held, { picture: { asset: 'cup', alt: 'A cup of coffee' } })).toBe('social-picture');
  });
});

function sampleTexts(layout: string): Record<string, unknown> {
  const full = sampleContent(findLayout(layout)!, 'typical') as Record<string, unknown>;
  return Object.fromEntries(Object.entries(full).filter(([, v]) => typeof v === 'string'));
}
