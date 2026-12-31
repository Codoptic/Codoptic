import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { Board, BoardBoxes, ChangeRequest, ChangeResult, Design, DesignElement, DesignNode } from '../../types';
import { runDesignTurn, type AgentEvent, type TurnStream } from '../loop';
import { runTool, type ToolPort } from '../tools';

const el = (id: string, tag: DesignElement['tag'], children: DesignNode[] = []): DesignElement => ({ id, tag, style: {}, children });

function design(): Design {
  const home: Board = {
    id: 'board-1', name: 'Cover', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844,
    root: el('board-1-root', 'div', [el('title', 'h1', [{ text: 'Welcome' }]), el('cta', 'button', [{ text: 'Continue' }])]),
  };
  return { format: 1, id: 'd1', title: 'Demo', revision: 4, pages: [{ id: 'p1', name: 'Page 1' }], boards: [home], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: { a1: { id: 'a1', name: 'hero.png', mime: 'image/png', data: '' } } as Design['assets'], createdAt: 0, updatedAt: 0 };
}

function port(d: Design, requests: ChangeRequest[]): ToolPort {
  let n = 0;
  return {
    read: () => d,
    apply: (req): ChangeResult => { requests.push(req); return { ok: true, revision: req.base + 1, applied: req.ops }; },
    boardHtml: (_d, boardId) => `<board id="${boardId}"><h1 id="title">Welcome</h1></board>`,
    elementHtml: (_d, _b, id) => (id === 'title' ? '<h1 id="title">Welcome</h1>' : undefined),
    parseBoardHtml: (html) => (html.trim() ? { ok: true, root: el('new-root', 'div', [{ text: html.replace(/<[^>]+>/g, '') }]) } : { ok: false, error: 'the HTML is empty' }),
    parseFragment: (html) => ({ ok: true, element: el('frag', 'p', [{ text: html.replace(/<[^>]+>/g, '') }]) }),
    measure: (): BoardBoxes | undefined => undefined,
    newId: () => `new${++n}`,
  };
}

/** What the person reads: the first line of each tool's reply, as the loop reports it. */
const shownLine = (out: { text: string; shown?: string }) => (out.shown ?? out.text).split('\n')[0] ?? '';

describe('what the person is shown after a tool runs', () => {
  it('names the page, not its internal id, when elements are changed', async () => {
    const requests: ChangeRequest[] = [];
    const out = await runTool('change_elements', { board: 'board-1', changes: [{ id: 'title', text: 'Good evening' }] }, port(design(), requests));
    expect(out.isError).toBeFalsy();
    expect(shownLine(out)).toBe('Changed 1 element on Cover.');
    expect(out.text).toContain('board-1');
    expect(requests[0]?.label).toBe('Changed 1 element on Cover');
    expect(requests[0]?.label).not.toMatch(/title|board-1/);
  });

  it('names the page in a refusal the person reads, and keeps the id for the model', async () => {
    const refusing: ToolPort = { ...port(design(), []), apply: () => ({ ok: false, why: 'gone', detail: '', revision: 4 }) };
    const out = await runTool('change_elements', { board: 'board-1', changes: [{ id: 'title', text: 'Hi' }] }, refusing);
    expect(out.isError).toBe(true);
    expect(shownLine(out)).toBe('The change was not made: something it names is gone on Cover.');
    expect(out.text).toContain('board-1');
  });

  it('keeps the ids in what the model is sent', async () => {
    const out = await runTool('change_elements', { board: 'board-1', changes: [{ id: 'title', text: 'Hi' }] }, port(design(), []));
    expect(out.text).toContain('board-1');
    expect(out.text).toContain('title');
  });

  it('names the page when a board is added, and when a picture is placed', async () => {
    const requests: ChangeRequest[] = [];
    const added = await runTool('write_board', { name: 'Pricing', kind: 'screen', width: 390, height: 844, html: '<div>Plans</div>' }, port(design(), requests));
    expect(shownLine(added)).toBe('Added "Pricing" as screen 390×844.');
    const d = design();
    d.boards[0]!.root.children.push(el('hero-img', 'img'));
    const placed = await runTool('place_picture', { board: 'board-1', id: 'hero-img', asset: 'a1' }, port(d, []));
    expect(shownLine(placed)).toBe('Put a picture on Cover.');
    expect(placed.text).toContain('hero-img');
  });

  it('shows the person the same page name in the loop, and not the id', async () => {
    const calls: ToolCall[] = [{ id: 'c1', name: 'change_elements', input: { board: 'board-1', changes: [{ id: 'title', text: 'Hi' }] } }];
    const steps: AssistantTurn[] = [
      { text: '', toolCalls: calls, stopReason: 'tool_use' },
      { text: 'Done.', toolCalls: [], stopReason: 'end_turn' },
    ];
    let i = 0;
    const stream: TurnStream = async function* (_messages: ChatMessage[]) {
      const turn = steps[i++];
      if (!turn) throw new Error('the script ran out');
      yield { type: 'final', turn } as ChatWithToolsStreamEvent;
    };
    const events: AgentEvent[] = [];
    await runDesignTurn({ system: 's', user: 'Change the title.', port: port(design(), []), stream, emit: (e) => events.push(e) });
    const tool = events.find((e) => e.type === 'tool');
    expect(tool && 'summary' in tool ? tool.summary : '').toBe('Changed 1 element on Cover.');
  });
});
