import { describe, expect, it } from 'vitest';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { streamAnswer } from '../run/shared';
import { noteShownText, unshownRemainder } from '../streamedText';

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

describe('unshownRemainder', () => {
  it('keeps only the sentences the model did not already say', () => {
    const emit = {};
    noteShownText(emit, 'Fixed the stacked discount bug in `src/discounts.mjs`. Tests pass.');
    const answer = 'Fixed the stacked discount bug in `src/discounts.mjs`. Tests pass. Updated 1 file in shop: `src/discounts.mjs`. Validation: 1 passed.';
    expect(unshownRemainder(emit, answer)).toBe('Updated 1 file in shop: `src/discounts.mjs`. Validation: 1 passed.');
  });

  it('returns the whole answer when nothing was shown, and nothing when all of it was', () => {
    expect(unshownRemainder({}, 'Done. Validation: 1 passed.')).toBe('Done. Validation: 1 passed.');
    const emit = {};
    noteShownText(emit, 'Done. Validation: 1 passed.');
    expect(unshownRemainder(emit, 'Done.\n\nValidation: 1 passed.')).toBe('');
  });
});

describe('what is left to say keeps its shape', () => {
  it('keeps a list as a list, and code whole', () => {
    const emit = {};
    noteShownText(emit, 'Some other words.');
    const answer = 'Done:\n- one: added a total.\n- two: added a test.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```';
    expect(unshownRemainder(emit, answer)).toBe(answer);
  });

  it('drops only the sentences already shown', () => {
    const emit = {};
    noteShownText(emit, '- one: added a total.');
    expect(unshownRemainder(emit, '- one: added a total.\n- two: added a test.')).toBe('- two: added a test.');
  });
});
