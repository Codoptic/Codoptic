import { describe, expect, it } from 'vitest';
import { foldOldMessages } from '../foldOldMessages';
import { buildOpenAIToolMessages } from '../openaiCompat';
import type { ChatMessage } from '../types';

const conversation = (turns: number) => buildOpenAIToolMessages([
  { role: 'system', content: 'Contract.' },
  { role: 'user', content: 'Build it.' },
  ...Array.from({ length: turns }, (_, i): ChatMessage[] => [
    { role: 'assistant', content: `step ${i}`, toolCalls: [{ id: `a${i}`, name: 'read_file', input: { path: `f${i}` } }, { id: `b${i}`, name: 'glob', input: {} }] },
    { role: 'tool', content: '', toolResults: [{ toolCallId: `a${i}`, content: `body ${i}` }, { toolCallId: `b${i}`, content: `list ${i}` }] },
  ] as ChatMessage[]).flat(),
]);

describe('foldOldMessages', () => {
  it('leaves a conversation within the limit alone', () => {
    const messages = conversation(166);
    expect(messages).toHaveLength(500);
    expect(foldOldMessages(messages, 500)).toBe(messages);
  });

  it('keeps every word, the system message first, and each result behind its call', () => {
    for (const turns of [167, 233, 234, 400, 1_000]) {
      const messages = conversation(turns);
      const out = foldOldMessages(messages, 500);
      expect(out.length).toBeLessThanOrEqual(500);
      expect(out[0]).toEqual(messages[0]);
      expect(out[2]!.role).toBe('assistant');
      expect(out.at(-1)).toEqual(messages.at(-1));
      const all = JSON.stringify(out);
      for (let i = 0; i < turns; i += 1) expect(all.includes(`body ${i}`) && all.includes(`list ${i}`) && all.includes(`f${i}`)).toBe(true);
    }
  });

  it('keeps the same opening while the conversation grows, so it can stay cached', () => {
    expect(foldOldMessages(conversation(180), 500)[1]).toEqual(foldOldMessages(conversation(220), 500)[1]);
  });
});
