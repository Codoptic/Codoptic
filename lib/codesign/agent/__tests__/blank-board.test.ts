/** A new design opens with one blank board. What the agent draws goes on it, whatever the board is called. */
import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent } from '@/lib/agent/providers/types';
import type { ChangeRequest, ChangeResult, Design } from '../../types';
import { findLayout } from '../../layouts';
import { sampleContent } from '../../layouts/__tests__/samples';
import { applyOps } from '../../ops';
import { newDesign } from '../../template';
import { buildPlan, planSpots } from '../build';
import type { TurnStream } from '../loop';
import type { DesignPlan } from '../plan';
import { runTool, type ToolPort } from '../tools';

function port(kind: 'poster' | 'slide' = 'poster') {
  const state = { design: newDesign('d1', 'Open day', kind, 0) as Design };
  let n = 0;
  const p: ToolPort = {
    read: () => state.design,
    apply: (req: ChangeRequest): ChangeResult => {
      const out = applyOps(state.design, req.ops);
      if (!out.ok) return { ok: false, why: out.why, detail: out.detail, revision: state.design.revision };
      state.design = { ...out.design, revision: state.design.revision + 1 };
      return { ok: true, revision: state.design.revision, applied: out.applied };
    },
    boardHtml: () => '',
    elementHtml: () => undefined,
    parseBoardHtml: () => ({ ok: true, root: { id: 'root', tag: 'div', style: {}, children: [{ text: 'Open day' }] }, dropped: [] }) as never,
    parseFragment: () => ({ ok: false, error: 'not used' }),
    measure: () => undefined,
    newId: () => `n${++n}`,
  };
  return { p, state };
}

const plan = (kind: string, layout: string, size: string, names: string[]): DesignPlan =>
  ({ kind, title: 'Open day', theme: 'paper-serif', boards: names.map((name) => ({ name, purpose: name, layout, size })) }) as DesignPlan;

const writer = (layout: string): TurnStream => async function* (messages: ChatMessage[]) {
  void messages;
  const turn: AssistantTurn = { text: '', toolCalls: [{ id: 'c', name: 'fill_board', input: { content: sampleContent(findLayout(layout)!, 'typical', false, false) } }], stopReason: 'tool_use' };
  yield { type: 'final', turn } as ChatWithToolsStreamEvent;
};
const slides = (names: string[]) => plan('deck', 'slide-giant-word', 'slide', names);

describe('the blank board of a new design', () => {
  it.each(['Slide 1', 'Cover'])('is filled by a plan of one board called "%s"', async (name) => {
    const { p, state } = port('slide');
    const said = await buildPlan(slides([name]), { port: p, stream: writer('slide-giant-word'), brief: 'A slide' });
    expect(said).toMatch(/^Built 1 of 1/);
    expect(state.design.boards.map((b) => [b.id, b.name, b.x])).toEqual([['board-1', name, 0]]);
    expect(state.design.boards[0]!.root.children.length).toBeGreaterThan(0);
  });

  it('is filled once by a plan of several, and the rest stand beside it in order without a gap', async () => {
    const { p, state } = port('slide');
    await buildPlan(slides(['Cover', 'Problem', 'Slide 1']), { port: p, stream: writer('slide-giant-word'), brief: 'Three slides' });
    const row = [...state.design.boards].sort((a, b) => a.x - b.x);
    expect(row.map((b) => b.name)).toEqual(['Cover', 'Problem', 'Slide 1']);
    expect(row[0]!.x).toBe(0);
    expect(row.every((b, i) => i === 0 || b.x >= row[i - 1]!.x + row[i - 1]!.w)).toBe(true);
    expect(row.every((b) => b.root.children.length > 0)).toBe(true);
  });

  it('is filled by one board added by itself, and by one written as HTML', async () => {
    const a = port('slide');
    const filled = await runTool('fill_board', { name: 'Cover', layout: 'slide-giant-word', content: sampleContent(findLayout('slide-giant-word')!, 'typical', false, false) }, a.p);
    expect(filled.isError, filled.text).toBeFalsy();
    expect(a.state.design.boards.map((b) => b.name)).toEqual(['Cover']);
    const b = port();
    const written = await runTool('write_board', { name: 'Poster 1', kind: 'poster', width: 1080, height: 1350, html: '<div>Open day</div>' }, b.p);
    expect(written.isError, written.text).toBeFalsy();
    expect(b.state.design.boards).toHaveLength(1);
  });

  it('a board with something on it is never filled over', async () => {
    const { p, state } = port('slide');
    await buildPlan(slides(['Cover']), { port: p, stream: writer('slide-giant-word'), brief: 'A slide' });
    const again = await runTool('fill_board', { name: 'Cover', layout: 'slide-giant-word', content: sampleContent(findLayout('slide-giant-word')!, 'typical', false, false) }, p);
    expect(again.text).toMatch(/already has a board named "Cover"/);
    expect(planSpots(slides(['Ask']).boards, state.design).get('Ask')!.onto).toBeUndefined();
    expect(state.design.boards).toHaveLength(1);
  });
});
