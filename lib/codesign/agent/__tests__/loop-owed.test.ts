import { describe, expect, it } from 'vitest';
import type { ChatWithToolsStreamEvent } from '@/lib/agent/providers/types';
import { runDesignTurn, type TurnStream } from '../loop';
import type { ToolPort } from '../tools';

describe('a turn keeps going while boards in its plan are still owed', () => {
  it('does not stop after three steps with no change when the plan has boards left', async () => {
    let step = 0;
    const stream: TurnStream = async function* (): AsyncIterable<ChatWithToolsStreamEvent> {
      step += 1;
      if (step === 8) {
        yield { type: 'final', turn: { text: 'Made the deck.', toolCalls: [], stopReason: 'end_turn' } } satisfies ChatWithToolsStreamEvent;
        return;
      }
      yield { type: 'final', turn: { text: '', toolCalls: [{ id: `c${step}`, name: 'read_design', input: { n: step } }], stopReason: 'tool_use' } } satisfies ChatWithToolsStreamEvent;
    };
    const result = await runDesignTurn({
      system: 'sys',
      user: 'Make a deck',
      port: {} as ToolPort,
      stream,
      progress: () => 0,
      remaining: () => 2,
    });
    expect(result.reason).toBe('answered');
    expect(step).toBe(8);
  });

  it('still stops early when nothing is owed and the steps change nothing', async () => {
    let step = 0;
    const stream: TurnStream = async function* (): AsyncIterable<ChatWithToolsStreamEvent> {
      step += 1;
      yield { type: 'final', turn: { text: '', toolCalls: [{ id: `c${step}`, name: 'read_design', input: { n: step } }], stopReason: 'tool_use' } } satisfies ChatWithToolsStreamEvent;
    };
    const result = await runDesignTurn({ system: 'sys', user: 'Make a deck', port: {} as ToolPort, stream, progress: () => 0, remaining: () => 0 });
    expect(result.reason).toBe('steps');
    expect(step).toBe(3);
  });
});
