import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { Board, BoardBoxes, ChangeRequest, ChangeResult, Design, DesignElement } from '../../types';
import { runDesignTurn, type AgentEvent, type TurnStream } from '../loop';
import type { ToolPort } from '../tools';

const el = (id: string, tag: DesignElement['tag'], text?: string): DesignElement => ({ id, tag, style: {}, children: text ? [{ text }] : [] });

function design(): Design {
  const home: Board = {
    id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844,
    root: { id: 'b1-root', tag: 'div', style: {}, children: [el('title', 'h1', 'Welcome'), el('cta', 'button', 'Continue')] },
  };
  return { format: 1, id: 'd1', title: 'Demo', revision: 4, pages: [{ id: 'p1', name: 'Page 1' }], boards: [home], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}

/** A port with the outline HTML of one board; apply is the core's, faked to answer ok or stale. */
function port(apply: (req: ChangeRequest) => ChangeResult = (req) => ({ ok: true, revision: req.base + 1, applied: req.ops })): ToolPort {
  const d = design();
  return {
    read: () => d,
    apply,
    boardHtml: () => '<div id="b1-root"><h1 id="title">Welcome</h1><button id="cta">Continue</button></div>',
    elementHtml: (_d, _b, id) => (id === 'title' || id === 'cta' ? `<${id === 'title' ? 'h1' : 'button'} id="${id}">…</>` : undefined),
    parseBoardHtml: (html) => (html.includes('</') ? { ok: true, root: el('new-root', 'div', 'Changed') } : { ok: false, error: 'the HTML is cut off before its last closing tag' }),
    parseFragment: () => ({ ok: true, element: el('new', 'p', 'New') }),
    measure: (): BoardBoxes | undefined => undefined,
    newId: () => 'n1',
  };
}

type Scripted = { text: string; calls?: ToolCall[] } | { hang: true } | { fail: string };

/** A model stream that plays the scripted turns in order, and records what it was sent each time. */
function scripted(steps: Scripted[]) {
  const seen: ChatMessage[][] = [];
  let i = 0;
  const stream: TurnStream = async function* (messages, _tools, signal) {
    seen.push(messages.map((m) => ({ ...m })));
    const step = steps[i++];
    if (!step) throw new Error('the script ran out');
    if ('fail' in step) throw new Error(step.fail);
    if ('hang' in step) {
      await new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      return;
    }
    if (step.text) yield { type: 'text_delta', delta: step.text } as ChatWithToolsStreamEvent;
    const turn: AssistantTurn = { text: step.text, toolCalls: step.calls ?? [], stopReason: step.calls?.length ? 'tool_use' : 'end_turn' };
    yield { type: 'final', turn } as ChatWithToolsStreamEvent;
  };
  return { stream, seen };
}

const call = (id: string, name: string, input: Record<string, unknown>): ToolCall => ({ id, name, input });

async function run(steps: Scripted[], p: ToolPort = port(), extra: { signal?: AbortSignal; maxSteps?: number } = {}) {
  const { stream, seen } = scripted(steps);
  const events: AgentEvent[] = [];
  const result = await runDesignTurn({ system: 'You design.', user: 'Make the button red.', port: p, stream, emit: (e) => events.push(e), ...extra });
  return { result, events, seen };
}

describe('the design turn loop', () => {
  it('keeps the prose beside a tool call and answers after the tool result', async () => {
    const { result, events, seen } = await run([
      { text: 'I will read the board first. ', calls: [call('c1', 'read_board', { board: 'b1' })] },
      { text: 'The button is now red.' },
    ]);
    expect(result.reason).toBe('answered');
    // The words beside the tool call are streamed as their own paragraph; the answer is what was said last.
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe('I will read the board first. \n\nThe button is now red.');
    expect(result.text).toBe('The button is now red.');
    expect(events.filter((e) => e.type === 'tool')).toEqual([expect.objectContaining({ name: 'read_board', ok: true })]);
    // The second model call sees the tool result against the first call's id.
    const second = seen[1]!;
    expect(second.some((m) => m.role === 'tool' && m.toolResults?.[0]?.toolCallId === 'c1')).toBe(true);
  });

  it('gives a missing id back to the model as an error it can act on', async () => {
    const { result, events, seen } = await run([
      { text: '', calls: [call('c1', 'change_elements', { board: 'b1', changes: [{ id: 'gone', text: 'Hi' }] })] },
      { text: 'That element is not on the board; I will use the button.' },
    ]);
    expect(result.reason).toBe('answered');
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', name: 'change_elements', ok: false }));
    const toolResult = seen[1]!.find((m) => m.role === 'tool')?.toolResults?.[0];
    expect(toolResult?.isError).toBe(true);
    expect(toolResult?.content).toMatch(/gone/);
  });

  it('refuses a half-written board and says what to do', async () => {
    const { events, seen } = await run([
      { text: '', calls: [call('c1', 'write_board', { board: 'b2', name: 'Notes', kind: 'screen', width: 390, height: 844, html: '<div id="x"><p>cut off' })] },
      { text: 'Sorry, the board was cut off. I will write it again in full.' },
    ]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool', name: 'write_board', ok: false }));
    expect(seen[1]!.find((m) => m.role === 'tool')?.toolResults?.[0]?.content).toMatch(/cut off/);
  });

  it('gives a stale change back with the present state of the element', async () => {
    const stale = (): ChangeResult => ({ ok: false, why: 'stale', revision: 9, touched: ['el:cta'], design: design() });
    const { seen } = await run(
      [
        { text: '', calls: [call('c1', 'change_elements', { board: 'b1', changes: [{ id: 'cta', text: 'Go' }] })] },
        { text: 'The button changed under me; I will read it again.' },
      ],
      port(stale),
    );
    const content = seen[1]!.find((m) => m.role === 'tool')?.toolResults?.[0]?.content ?? '';
    expect(content).toMatch(/Read the board again/);
  });

  it('stops at once when the person presses Stop', async () => {
    const controller = new AbortController();
    const pending = run([{ hang: true }], port(), { signal: controller.signal });
    controller.abort();
    const { result, events } = await pending;
    expect(result.reason).toBe('stopped');
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'stopped' });
  });

  it('ends after the step cap instead of running on', async () => {
    const forever: Scripted[] = Array.from({ length: 4 }, (_, i) => ({ text: '', calls: [call(`c${i}`, 'read_outline', {})] }));
    const { result } = await run(forever, port(), { maxSteps: 3 });
    expect(result.reason).toBe('steps');
  });

  it('reports a model failure as an error and keeps the text said so far', async () => {
    const { result, events } = await run([{ text: 'Working on it. ', calls: [call('c1', 'read_outline', {})] }, { fail: 'the provider timed out' }]);
    expect(result.reason).toBe('error');
    expect(result.text).toBe('Working on it. ');
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'error', message: 'the provider timed out' });
  });

  it('answers an unknown tool name with the list of tools that exist', async () => {
    const { seen } = await run([{ text: '', calls: [call('c1', 'make_coffee', {})] }, { text: 'I will use the tools that exist.' }]);
    expect(seen[1]!.find((m) => m.role === 'tool')?.toolResults?.[0]?.content).toMatch(/read_outline/);
  });
});
