import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { ChangeRequest, ChangeResult, Design } from '../../types';
import { findLayout } from '../../layouts';
import { sampleContent } from '../../layouts/__tests__/samples';
import { buildPlan, MAX_BUILD_ATTEMPTS, workerSystem } from '../build';
import type { DesignPlan } from '../plan';
import type { TurnStream } from '../loop';
import type { ToolPort } from '../tools';

/** A design held in memory: applies the requests it is given, and counts the saves. */
function memoryPort() {
  const state = {
    design: { format: 1, id: 'd1', title: 'Brightwell', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as Design,
    saves: 0,
  };
  let n = 0;
  const port: ToolPort = {
    read: () => state.design,
    apply: (req: ChangeRequest): ChangeResult => {
      const d = structuredClone(state.design);
      for (const op of req.ops) {
        if (op.op === 'board.add') d.boards.push(op.board);
        if (op.op === 'board.remove') d.boards = d.boards.filter((b) => b.id !== op.board);
        if (op.op === 'token.put') d.tokens = [...d.tokens.filter((t) => t.name !== op.token.name), op.token];
      }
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
    publish: async () => { state.saves += 1; },
  };
  return { port, state };
}

/** A scripted model for the board workers. The board's name is read from the worker's system text. */
function workers(script: (board: string, attempt: number, lastResult?: string) => ToolCall[] | string) {
  const counts = new Map<string, number>();
  const stream: TurnStream = async function* (messages: ChatMessage[]) {
    const name = /Board: "([^"]+)"/.exec(messages[0]?.content ?? '')?.[1] ?? '?';
    const attempt = (counts.get(name) ?? 0) + 1;
    counts.set(name, attempt);
    const lastResult = [...messages].reverse().find((m) => m.role === 'tool')?.toolResults?.[0]?.content;
    const out = script(name, attempt, lastResult);
    const calls = typeof out === 'string' ? [] : out;
    const turn: AssistantTurn = { text: typeof out === 'string' ? out : '', toolCalls: calls, stopReason: calls.length ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
  return { stream, counts };
}

const plan: DesignPlan = {
  kind: 'deck',
  title: 'Brightwell Labs',
  theme: 'paper-serif',
  boards: [
    { name: 'Cover', purpose: 'Brightwell Labs raises $2.4m', layout: 'slide-cover-centre', size: 'slide' },
    { name: 'Problem', purpose: 'Frost takes fruit before anyone sees it', layout: 'slide-giant-word', size: 'slide' },
    { name: 'Traction', purpose: 'Fourteen paying farms', layout: 'slide-dark-metric', size: 'slide' },
    { name: 'Ask', purpose: 'We are raising the next round', layout: 'slide-closing-action', size: 'slide' },
  ],
};

const typical = (layout: string) => sampleContent(findLayout(layout)!, 'typical', false, false);

function fill(id: string, name: string, layout: string, content: Record<string, unknown>, extra: Record<string, unknown> = {}): ToolCall {
  return { id, name: 'fill_board', input: { name, layout, content, ...extra } };
}

describe('building a plan fills its boards side by side', () => {
  it('sends a made-up figure back once, then draws what the writer gives', async () => {
    const one: DesignPlan = { ...plan, boards: [{ name: 'Problem', purpose: 'Growers water blind', layout: 'slide-section', size: 'slide' }] };
    for (const stubborn of [false, true]) {
      const { port, state } = memoryPort();
      const told: string[] = [];
      const { stream, counts } = workers((name, attempt, last) => {
        if (last) told.push(last);
        const title = attempt === 1 || stubborn ? 'Growers waste 30% of their water' : 'Growers water blind';
        return [fill(`c-${attempt}`, name, 'slide-section', { ...typical('slide-section'), title })];
      });
      await buildPlan(one, { port, stream, brief: 'Seed deck for Brightwell Labs, 14 paying farms' });
      expect(counts.get('Problem')).toBe(2);
      expect(told[0]).toContain('The brief does not give: ');
      expect(told[0]).toContain('30%');
      expect(state.design.boards).toHaveLength(1);
      expect(JSON.stringify(state.design.boards[0]!.root).includes('30%')).toBe(stubborn);
    }
  });

  it('fills every board, keeps the planned order on the canvas, and saves as each board is ready', async () => {
    const { port, state } = memoryPort();
    const { stream } = workers((name) => {
      const b = plan.boards.find((x) => x.name === name)!;
      return [fill(`c-${name}`, name, b.layout, typical(b.layout))];
    });
    const summary = await buildPlan(plan, { port, stream, brief: 'Seed deck for Brightwell Labs' });
    expect(summary).toMatch(/Built 4 of 4 boards/);
    expect(summary).toMatch(/already on the canvas.*do not fill them again/is);
    expect(state.design.boards.map((b) => b.name)).toEqual(['Cover', 'Problem', 'Traction', 'Ask']);
    const xs = state.design.boards.map((b) => b.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(state.saves).toBe(4);
  });

  it('keeps the planned name, layout and size, whatever a writer sends', async () => {
    const { port, state } = memoryPort();
    const { stream } = workers((name) => {
      const b = plan.boards.find((x) => x.name === name)!;
      // What real writers did: each named its board Cover and laid it out as one.
      return [fill(`c-${name}`, 'Cover', 'slide-cover-centre', typical(b.layout), { size: 'slide' })];
    });
    await buildPlan(plan, { port, stream, brief: 'Seed deck' });
    expect(state.design.boards.map((b) => [b.name, b.fill?.layout])).toEqual(plan.boards.map((b) => [b.name, b.layout]));
  });

  it('tells a writer what its board is for, what the others say, and that writing is wanted but facts are not made up', () => {
    const system = workerSystem(plan, plan.boards[1]!);
    expect(system).toContain('Frost takes fruit before anyone sees it');
    expect(system).toContain('"Traction" (Fourteen paying farms)');
    expect(system).toContain('Fill every slot this board can use');
    expect(system).toContain('comes only from the brief');
  });

  it('retries only the board whose words were refused, and shows the model the slot to change', async () => {
    const { port, state } = memoryPort();
    const seen: string[] = [];
    const { stream, counts } = workers((name, attempt, last) => {
      const b = plan.boards.find((x) => x.name === name)!;
      if (name === 'Problem' && attempt === 1) return [fill('bad', name, b.layout, {})];
      if (name === 'Problem' && attempt === 2) seen.push(last ?? '');
      return [fill(`ok-${name}`, name, b.layout, typical(b.layout))];
    });
    const summary = await buildPlan(plan, { port, stream, brief: 'Seed deck' });
    expect(summary).toMatch(/Built 4 of 4 boards/);
    expect(counts.get('Problem')).toBe(2);
    expect(counts.get('Cover')).toBe(1);
    expect(seen[0]).toMatch(/is required/);
    expect(state.design.boards).toHaveLength(4);
  });

  it('draws a board from a nearby layout of its family when its own layout keeps failing, and says which', async () => {
    const { port, state } = memoryPort();
    const { stream } = workers((name) => {
      const b = plan.boards.find((x) => x.name === name)!;
      // The big-number board is refused every time: its figure value is longer than the figure slot allows.
      if (name === 'Traction') return [fill('x', name, b.layout, { ...typical(b.layout), figure: [{ value: '1,400,000,000,000', label: 'paying farms' }] })];
      return [fill(`ok-${name}`, name, b.layout, typical(b.layout))];
    });
    const summary = await buildPlan(plan, { port, stream, brief: 'Seed deck' });
    expect(summary).toMatch(/Built 4 of 4 boards/);
    expect(summary).toMatch(/Traction was drawn with slide-[a-z-]+ instead of slide-dark-metric/);
    expect(state.design.boards.find((b) => b.name === 'Traction')?.fill?.layout).not.toBe('slide-dark-metric');
  });

  it('says plainly which board could not be drawn, and keeps the others', async () => {
    const { port, state } = memoryPort();
    const { stream } = workers((name) => {
      const b = plan.boards.find((x) => x.name === name)!;
      if (name === 'Ask') return 'I am not sure what to write here.';
      return [fill(`ok-${name}`, name, b.layout, typical(b.layout))];
    });
    const summary = await buildPlan(plan, { port, stream, brief: 'Seed deck' });
    expect(summary).toMatch(/Built 3 of 4 boards/);
    expect(summary).toMatch(/Ask could not be drawn/);
    expect(state.design.boards.map((b) => b.name)).not.toContain('Ask');
    expect(MAX_BUILD_ATTEMPTS).toBeGreaterThanOrEqual(2);
  });

  it('lists the words it could not check as sample words, once, under Check these', async () => {
    const { port } = memoryPort();
    const { stream } = workers((name) => {
      const b = plan.boards.find((x) => x.name === name)!;
      if (name === 'Traction') return [fill('s', name, b.layout, typical(b.layout), { samples: ['figure'] })];
      return [fill(`ok-${name}`, name, b.layout, typical(b.layout))];
    });
    const summary = await buildPlan(plan, { port, stream, brief: 'Seed deck' });
    expect(summary.match(/Check these:/g)?.length ?? 0).toBe(1);
    expect(summary).toMatch(/Traction: figure \(sample words\)/);
  });

  it('never runs more than four boards at once', async () => {
    const { port } = memoryPort();
    let running = 0;
    let peak = 0;
    const eight: DesignPlan = { ...plan, boards: Array.from({ length: 8 }, (_, i) => ({ ...plan.boards[i % 4]!, name: `S${i + 1}` })) };
    const stream: TurnStream = async function* (messages: ChatMessage[]) {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 25));
      running -= 1;
      const name = /Board: "([^"]+)"/.exec(messages[0]?.content ?? '')?.[1] ?? '';
      const b = eight.boards.find((x) => x.name === name)!;
      yield { type: 'final', turn: { text: '', toolCalls: [fill(`c-${name}`, name, b.layout, typical(b.layout))], stopReason: 'tool_use' } as AssistantTurn } as ChatWithToolsStreamEvent;
    };
    const summary = await buildPlan(eight, { port, stream, brief: 'Eight slides' });
    expect(summary).toMatch(/Built 8 of 8 boards/);
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });
});

describe('a board whose chart words are refused is still drawn, with its chart named as samples', () => {
  it('draws the dashboard with sample numbers in the refused chart and names it', async () => {
    const dash: DesignPlan = { kind: 'dashboard', title: 'Cobalt Logistics', theme: 'paper-serif', boards: [{ name: 'Dashboard', purpose: 'Dispatches per hour', layout: 'dashboard-overview', size: 'screen' }] } as unknown as DesignPlan;
    const { port, state } = memoryPort();
    const badChart = (): Record<string, unknown> => {
      const content = typical('dashboard-overview') as Record<string, unknown>;
      const trend = content.dash_trend as { labels: string[]; values: unknown[] };
      return { ...content, dash_trend: { ...trend, values: trend.labels.map(() => 'many') } };
    };
    const { stream } = workers((name) => [fill(`bad-${name}`, name, 'dashboard-overview', badChart())]);
    const summary = await buildPlan(dash, { port, stream, brief: 'Dispatches per hour for Cobalt Logistics' });
    expect(state.design.boards.map((b) => b.name)).toEqual(['Dashboard']);
    expect(summary).toMatch(/Built 1 of 1 boards/);
    expect(summary).toMatch(/dash_trend/);
  });
});
