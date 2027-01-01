import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { earlierTurns } from '../earlierTurns';

// A saved thread of three turns as a `codoptic exec --continue` run leaves it: the agent's steps (tool calls and output)
// sit between each question and its answer, and the harness writes its own notes.
const thread: ChatMessage[] = [
  { role: 'system', content: 'You are Codoptic.' },
  { role: 'user', content: 'Mission state: keep it.', harness: 'reload' },
  { role: 'user', content: 'Turn one: name a colour.' },
  { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'read_file', input: {} }] },
  { role: 'tool', content: 'file text', toolResults: [] },
  { role: 'assistant', content: 'Blue.' },
  { role: 'user', content: 'Turn two: name a fruit.' },
  { role: 'assistant', content: 'Apple.' },
  { role: 'user', content: 'Turn three: name a number.' },
  { role: 'assistant', content: 'Seven.' },
];

describe('the turns of a conversation the page did not start', () => {
  it('returns every turn before the latest, each question with the last words said in reply', () => {
    expect(earlierTurns(thread)).toEqual([
      { role: 'user', content: 'Turn one: name a colour.' },
      { role: 'assistant', content: 'Blue.' },
      { role: 'user', content: 'Turn two: name a fruit.' },
      { role: 'assistant', content: 'Apple.' },
    ]);
  });

  it('is empty for a conversation with one turn, so that conversation does not change', () => {
    expect(earlierTurns(thread.slice(0, 3))).toEqual([]);
  });

  it('keeps a question whose reply was never saved, and leaves out tool output', () => {
    const unanswered: ChatMessage[] = [
      { role: 'user', content: 'First.' },
      { role: 'assistant', content: 'One.' },
      { role: 'user', content: 'Second, no reply yet.' },
      { role: 'user', content: 'Latest.' },
    ];
    expect(earlierTurns(unanswered)).toEqual([
      { role: 'user', content: 'First.' },
      { role: 'assistant', content: 'One.' },
      { role: 'user', content: 'Second, no reply yet.' },
    ]);
  });
});
