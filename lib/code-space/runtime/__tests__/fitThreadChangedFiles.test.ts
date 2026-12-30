import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers/types';
import { estimateThreadTokens, fitThreadToBudget } from '../compactionEngine';

// After an overflow drops the oldest turns, the thread must still name every file this run changed.
function longThread(turns: number): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: 'System contract.' }, { role: 'user', content: 'Task: fix the parser' }];
  for (let index = 0; index < turns; index += 1) {
    const id = `call-${index}`;
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id, name: 'read_file', input: { path: `src/f${index}.ts` } }] } as ChatMessage);
    messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: id, content: `src/f${index}.ts\n${'x'.repeat(1_400)}` }] } as ChatMessage);
  }
  return messages;
}

const noteCount = (messages: ChatMessage[]) => messages.filter((message) => message.harness === 'note' && message.content.includes('Earlier steps of this work were dropped')).length;

describe('dropping old turns to fit the window', () => {
  it('names every file the run changed, in one note', () => {
    const messages = longThread(100);
    const changed = ['src/early.ts', 'src/parser.ts'];
    expect(fitThreadToBudget(messages, 5_000, true, changed)).toBe(true);
    expect(estimateThreadTokens(messages)).toBeLessThanOrEqual(5_000);
    const note = messages.find((message) => message.harness === 'note' && message.content.includes('Earlier steps of this work were dropped'));
    expect(note?.content).toContain('src/early.ts');
    expect(note?.content).toContain('src/parser.ts');
    expect(noteCount(messages)).toBe(1);
  });

  it('updates the same note on a later overflow instead of adding another', () => {
    const messages = longThread(100);
    fitThreadToBudget(messages, 5_000, true, ['src/early.ts']);
    messages.push(...longThread(60).slice(2));
    fitThreadToBudget(messages, 5_000, true, ['src/early.ts', 'src/later.ts']);
    expect(noteCount(messages)).toBe(1);
    expect(messages.find((message) => message.harness === 'note' && message.content.includes('dropped'))?.content).toContain('src/later.ts');
  });

  it('never separates a call from its result', () => {
    const messages = longThread(100);
    fitThreadToBudget(messages, 5_000, true, ['src/early.ts']);
    messages.forEach((message, index) => {
      if (message.role !== 'assistant' || !message.toolCalls?.length) return;
      expect(messages[index + 1]?.toolResults?.[0]?.toolCallId).toBe(message.toolCalls[0]!.id);
    });
  });
});
