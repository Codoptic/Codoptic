import { describe, expect, it } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { streamAnswer } from '../run/shared';
import { noteShownText } from '../streamedText';

describe('final answer is not printed twice', () => {
  it('skips the text the model already streamed, and prints a different answer as a new message', async () => {
    const events: AgentSSEEvent[] = [];
    const emit = (event: AgentSSEEvent) => {
      events.push(event);
    };
    noteShownText(emit, 'Fixed the  rounding bug.\nTests pass.');
    await streamAnswer('Fixed the rounding bug.', emit, async () => {});
    expect(events.filter((e) => e.type === 'text_delta')).toHaveLength(0);

    await streamAnswer('Changed 2 files; 14 tests pass.', emit, async () => {});
    const deltas = events.filter((e): e is Extract<AgentSSEEvent, { type: 'text_delta' }> => e.type === 'text_delta');
    expect(deltas[0]?.newMessage).toBe(true);
    expect(deltas.map((d) => d.delta).join('')).toBe('Changed 2 files; 14 tests pass.');
  });
});
