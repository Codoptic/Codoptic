import { describe, expect, it } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolCall } from '@/lib/agent/providers/types';
import type { Board, ChangeRequest, ChangeResult, Design, DesignElement } from '../../types';
import { runDesignTurn, type TurnStream } from '../loop';
import type { ToolPort } from '../tools';

const el = (id: string, tag: DesignElement['tag'], text?: string): DesignElement => ({ id, tag, style: {}, children: text ? [{ text }] : [] });

function port(): ToolPort {
  const home: Board = { id: 'b1', name: 'Home', page: 'p1', kind: 'screen', x: 0, y: 0, w: 390, h: 844, root: { id: 'b1-root', tag: 'div', style: {}, children: [el('title', 'h1', 'Welcome')] } };
  const d: Design = { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [home], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
  return {
    read: () => d,
    apply: (req: ChangeRequest): ChangeResult => ({ ok: true, revision: req.base + 1, applied: req.ops }),
    boardHtml: () => '',
    elementHtml: () => undefined,
    parseBoardHtml: () => ({ ok: false, error: 'not used' }),
    parseFragment: () => ({ ok: false, error: 'not used' }),
    measure: () => undefined,
    newId: () => 'n1',
  };
}

const BREAK = new Error('Upstream stream ended before completion');

/** Step one draws a board (counted by progress), then the stream breaks off `breaks` times before it answers. */
function brokenAfterBoard(breaks: number) {
  let made = 0;
  let calls = 0;
  const stream: TurnStream = async function* (_m: ChatMessage[]) {
    calls += 1;
    if (calls === 1) {
      made += 1;
      const call: ToolCall = { id: 'c1', name: 'read_outline', input: {} };
      yield { type: 'final', turn: { text: 'Drew the cover.', toolCalls: [call], stopReason: 'tool_use' } as AssistantTurn } as ChatWithToolsStreamEvent;
      return;
    }
    if (calls <= 1 + breaks) throw BREAK;
    yield { type: 'final', turn: { text: 'Here is the design.', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn } as ChatWithToolsStreamEvent;
  };
  return { stream, calls: () => calls, progress: () => made };
}

describe('a stream that breaks off after boards were drawn', () => {
  it('asks once more for that step, and carries on when the second answer comes', async () => {
    const s = brokenAfterBoard(1);
    const r = await runDesignTurn({ system: 'sys', user: 'Make a deck', port: port(), stream: s.stream, progress: s.progress });
    expect(r.reason).toBe('answered');
    expect(s.calls()).toBe(3);
  });

  it('ends normally with the words already said when the second ask breaks off too, and no error', async () => {
    const s = brokenAfterBoard(2);
    const r = await runDesignTurn({ system: 'sys', user: 'Make a deck', port: port(), stream: s.stream, progress: s.progress });
    expect(r.reason).toBe('answered');
    expect(r.message).toBeUndefined();
    expect(s.calls()).toBe(3);
  });

  it('still reports an error when the stream breaks off before anything was drawn', async () => {
    const stream: TurnStream = async function* () {
      throw BREAK;
    };
    const r = await runDesignTurn({ system: 'sys', user: 'Make a deck', port: port(), stream, progress: () => 0 });
    expect(r.reason).toBe('error');
  });
});
