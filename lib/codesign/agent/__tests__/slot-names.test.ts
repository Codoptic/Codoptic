import { describe, expect, it } from 'vitest';
import { findLayout } from '../../layouts';
import type { Board, Design } from '../../types';
import { runTool, type ToolPort } from '../tools';
import { mapSlotNames } from '../slot-names';

describe('mapSlotNames maps a common other name to the layout slot it means', () => {
  it('maps headline to the one free title slot, and says so', () => {
    const r = mapSlotNames(findLayout('slide-closing-action')!, { headline: 'Let us talk', action: 'Book a visit' });
    expect(r.content).toEqual({ title: 'Let us talk', action: 'Book a visit' });
    expect(r.notes.join('\n')).toMatch(/"headline" is used as title on slide-closing-action/);
  });

  it('maps subheadline to lead, button to the action slot, and body to the one free text slot', () => {
    const r = mapSlotNames(findLayout('social-announce')!, { title: 'Bread on Friday', subheadline: 'Open from six', button: 'Order now' });
    expect(r.content).toEqual({ title: 'Bread on Friday', lead: 'Open from six', cta: 'Order now' });
    const body = mapSlotNames(findLayout('social-announce')!, { title: 'Bread on Friday', body: 'Sourdough' });
    expect(body.content).toEqual({ title: 'Bread on Friday', lead: 'Sourdough' });
  });

  it('drops an unknown name with a note, and never refuses the board for it', () => {
    const r = mapSlotNames(findLayout('slide-closing-action')!, { title: 'Book', action: 'Call', zebra: 'x' });
    expect(r.content).toEqual({ title: 'Book', action: 'Call' });
    expect(r.notes.join('\n')).toMatch(/"zebra" is not a slot of slide-closing-action, so it is left out/);
  });

  it('drops a mapped name when its one slot is already filled', () => {
    const r = mapSlotNames(findLayout('slide-closing-action')!, { title: 'Book', headline: 'Second', action: 'Call' });
    expect(r.content).toEqual({ title: 'Book', action: 'Call' });
    expect(r.notes.join('\n')).toMatch(/"headline" is not a slot of slide-closing-action/);
  });
});

function emptyDesign(boards: Board[] = []): Design {
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards, notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}

function fakePort(d: Design): ToolPort {
  let n = 0;
  return {
    read: () => d,
    apply: (req) => ({ ok: true, revision: req.base + 1, applied: req.ops }),
    boardHtml: () => '',
    elementHtml: () => undefined,
    parseBoardHtml: () => ({ ok: false, error: 'not used' }),
    parseFragment: () => ({ ok: false, error: 'not used' }),
    measure: () => undefined,
    newId: () => `new${++n}`,
  } as ToolPort;
}

describe('fill_board accepts a common slot name and says what it did', () => {
  it('draws the board with headline used as the title, and names the change in the reply', async () => {
    const out = await runTool('fill_board', { name: 'Ask', layout: 'slide-closing-action', content: { headline: 'Let us talk', action: 'Book a visit' } }, fakePort(emptyDesign()));
    expect(out.isError).toBeFalsy();
    expect(out.text).toMatch(/"headline" is used as title/);
  });
});
