import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { ChangeRequest, ChangeResult, Design } from '../../types';
import { buildPlan } from '../build';
import { checkPlan } from '../plan';
import type { TurnStream } from '../loop';
import type { ToolPort } from '../tools';

const sizes = (purpose: string, names: string[]) => names.map((name) => ({ name, purpose, layout: 'social-announce' }));

describe('a social plan with one thing in several sizes is one campaign, without a campaign id', () => {
  it('gives the boards of one thing the same campaign', () => {
    const r = checkPlan({
      kind: 'social',
      title: 'Bakery launch',
      boards: sizes('Fresh sourdough on Friday', ['Instagram square', 'LinkedIn banner', 'Story']),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const campaigns = r.plan.boards.map((b) => b.campaign);
    expect(campaigns[0]).toBeDefined();
    expect(campaigns).toEqual([campaigns[0], campaigns[0], campaigns[0]]);
  });

  it('keeps boards the person asked to be different (a series of tips) apart', () => {
    const r = checkPlan({
      kind: 'social',
      title: 'Bread tips',
      boards: [
        { name: 'Tip one', purpose: 'Tip one: knead slowly', layout: 'social-tips' },
        { name: 'Tip two', purpose: 'Tip two: rest the dough', layout: 'social-tips' },
        { name: 'Tip three', purpose: 'Tip three: bake hot', layout: 'social-tips' },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.boards.map((b) => b.campaign)).toEqual([undefined, undefined, undefined]);
  });
});

function memoryPort() {
  const state = { design: { format: 1, id: 'd1', title: 'Bakery', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as Design };
  let n = 0;
  const port: ToolPort = {
    read: () => state.design,
    apply: (req: ChangeRequest): ChangeResult => {
      const d = structuredClone(state.design);
      for (const op of req.ops) if (op.op === 'board.add') d.boards.push(op.board);
      d.revision += 1;
      state.design = d;
      return { ok: true, revision: d.revision, applied: req.ops };
    },
    boardHtml: () => '',
    elementHtml: () => undefined,
    parseBoardHtml: () => ({ ok: false, error: 'not used' }),
    parseFragment: () => ({ ok: false, error: 'not used' }),
    measure: () => undefined,
    newId: () => `b${++n}`,
  };
  return { port, state };
}

describe('the first board of a campaign sets the words, and the others use them', () => {
  it('gives the later sizes the first size\'s headline, body and button, cut to fit', async () => {
    const r = checkPlan({
      kind: 'social',
      title: 'Bakery launch',
      boards: sizes('Fresh sourdough on Friday', ['Instagram square', 'LinkedIn banner', 'Story']),
    });
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const copies: Record<string, Record<string, string>> = {
      'Instagram square': { title: 'Sourdough on Friday', lead: 'Open late, while stock lasts.', cta: 'Order ahead' },
      'LinkedIn banner': { title: 'Bread day, different words', lead: 'A line of its own.', cta: 'Book a loaf' },
      Story: { title: 'Friday loaves', lead: 'Other detail.', cta: 'Tap to order' },
    };
    const stream: TurnStream = async function* (messages: ChatMessage[]) {
      const name = /Board: "([^"]+)"/.exec(messages[0]?.content ?? '')?.[1] ?? '?';
      const content = copies[name] ?? {};
      const call: ToolCall = { id: `c-${name}`, name: 'fill_board', input: { name, layout: 'social-announce', content } };
      const turn: AssistantTurn = { text: '', toolCalls: [call], stopReason: 'tool_use' };
      yield { type: 'final', turn } as ChatWithToolsStreamEvent;
    };
    const { port, state } = memoryPort();
    await buildPlan(r.plan, { port, stream, brief: 'Bakery launch' });
    const byName = Object.fromEntries(state.design.boards.map((b) => [b.name, b.fill?.content as Record<string, string>]));
    expect(byName['Instagram square']?.title).toBe('Sourdough on Friday');
    expect(byName['LinkedIn banner']).toMatchObject({ title: 'Sourdough on Friday', lead: 'Open late, while stock lasts.', cta: 'Order ahead' });
    expect(byName.Story).toMatchObject({ title: 'Sourdough on Friday', cta: 'Order ahead' });
  });
});
