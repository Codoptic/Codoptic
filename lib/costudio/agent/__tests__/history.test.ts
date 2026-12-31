import { describe, expect, it } from 'vitest';
import type { ChatMessage, ChatWithToolsStreamEvent, ToolSpec } from '@/lib/agent/providers/types';
import { runFilmTurn, type TurnStream } from '../loop';
import { project } from '../../__tests__/fixtures';
import type { FilmPort } from '../tools';

const port: FilmPort = {
  read: async () => project(),
  create: async () => project(),
  remove: async () => undefined,
  change: async () => ({ ok: true, project: project(), changed: [], replayed: false }),
  makeStills: async () => ({ ok: true, ids: [] }),
  given: () => '',
} as unknown as FilmPort;

function capture() {
  const seen: ChatMessage[][] = [];
  const stream: TurnStream = (messages: ChatMessage[], _tools: ToolSpec[]) => ({
    async *[Symbol.asyncIterator]() {
      seen.push(messages.map((m) => ({ ...m })));
      yield { type: 'final', turn: { text: 'Done.', toolCalls: [] } } as unknown as ChatWithToolsStreamEvent;
    },
  });
  return { stream, seen };
}

describe('the history the agent is given', () => {
  it('puts the earlier turns before the new message, as real messages', async () => {
    const { stream, seen } = capture();
    const history: ChatMessage[] = [
      { role: 'user', content: 'Make a calm film' },
      { role: 'assistant', content: 'It is calm now.' },
    ];
    await runFilmTurn({ system: 'sys', user: 'Make it a bit calmer than that', history, port, ctx: { shape: null, rate: 170 }, stream });
    expect(seen[0]!.map((m) => [m.role, m.content])).toEqual([
      ['system', 'sys'],
      ['user', 'Make a calm film'],
      ['assistant', 'It is calm now.'],
      ['user', 'Make it a bit calmer than that'],
    ]);
  });

  it('gives no history when there is none', async () => {
    const { stream, seen } = capture();
    await runFilmTurn({ system: 'sys', user: 'Hello', port, ctx: { shape: null, rate: 170 }, stream });
    expect(seen[0]!.map((m) => m.role)).toEqual(['system', 'user']);
  });
});
