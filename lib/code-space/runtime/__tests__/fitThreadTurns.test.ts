import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { estimateThreadTokens, fitThreadToBudget } from '../compactionEngine';

// Many mid-sized results, none over the 1,500-character clip, can still be far over the window. The fit must then
// drop whole old turns: a tool call stays with its result, and the person's request is never dropped.

function longThread(turns: number): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: 'System contract.' }, { role: 'user', content: `BRIEF-KEEP ${'x'.repeat(200)}` }];
  for (let i = 0; i < turns; i += 1) {
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id: `c${i}`, name: 'read_file', input: { path: `src/f${i}.ts` } }] });
    messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: `c${i}`, content: 'y'.repeat(1_200) }] });
  }
  return messages;
}

describe('fitting a thread of many mid-sized messages', () => {
  it('drops whole old turns until the thread fits, keeping the brief and each call with its result', () => {
    const messages = longThread(30);
    fitThreadToBudget(messages, 4_000, true);
    expect(estimateThreadTokens(messages)).toBeLessThanOrEqual(4_000);
    expect(messages[1]?.content.startsWith('BRIEF-KEEP')).toBe(true);
    const calls = messages.flatMap((message) => message.toolCalls ?? []).map((call) => call.id);
    const results = messages.flatMap((message) => message.toolResults ?? []).map((result) => result.toolCallId);
    expect(results).toEqual(calls);
    expect(calls.at(-1)).toBe('c29');
  });

  it('leaves the thread alone when turns may not be dropped (saved threads keep their history)', () => {
    const messages = longThread(30);
    const before = messages.length;
    fitThreadToBudget(messages, 4_000);
    expect(messages.length).toBe(before);
  });
});
