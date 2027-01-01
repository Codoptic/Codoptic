import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { constitutionPrefix, NEWEST_NOTE } from '../compactionEngine';
import { earlierTurns } from '../earlierTurns';
import { formatSteerInjection } from '../steerQueue';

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
    expect(earlierTurns(thread, 'Turn three: name a number.')).toEqual([
      { role: 'user', content: 'Turn one: name a colour.' },
      { role: 'assistant', content: 'Blue.' },
      { role: 'user', content: 'Turn two: name a fruit.' },
      { role: 'assistant', content: 'Apple.' },
    ]);
  });

  it('is empty for a conversation with one turn, so that conversation does not change', () => {
    expect(earlierTurns(thread.slice(0, 3), 'Turn one: name a colour.')).toEqual([]);
  });

  it('keeps a question whose reply was never saved, and leaves out tool output', () => {
    const unanswered: ChatMessage[] = [
      { role: 'user', content: 'First.' },
      { role: 'assistant', content: 'One.' },
      { role: 'user', content: 'Second, no reply yet.' },
      { role: 'user', content: 'Latest.' },
    ];
    expect(earlierTurns(unanswered, 'Latest.')).toEqual([
      { role: 'user', content: 'First.' },
      { role: 'assistant', content: 'One.' },
      { role: 'user', content: 'Second, no reply yet.' },
    ]);
  });

  it('shows only what the person typed: not the project rules, the attached files or the line that says it came mid-run', () => {
    const dressed: ChatMessage[] = [
      { role: 'user', content: `${constitutionPrefix('# Rules\n\n---\n\nUse tabs.')}Add a test.\n--- FILE a.ts ---\nlet x = 1;` },
      { role: 'assistant', content: 'Added.' },
      { role: 'user', content: formatSteerInjection([{ id: '1', mode: 'queue', text: 'Use vitest.\nNot jest.', createdAt: 0, note: 'said twice' } as never]) },
      { role: 'assistant', content: 'Done.' },
      { role: 'user', content: `Latest.${NEWEST_NOTE}` },
    ];
    expect(earlierTurns(dressed, 'Latest.').map((turn) => turn.content)).toEqual(['Add a test.', 'Added.', 'Use vitest.\nNot jest.', 'Done.']);
  });

  it('leaves out what was said during the latest turn, and keeps every turn while the latest is not saved yet', () => {
    const steered: ChatMessage[] = [...thread, { role: 'user', content: 'And a letter.' }, { role: 'assistant', content: 'Q.' }];
    expect(earlierTurns(steered, 'Turn three: name a number.')).toHaveLength(4);
    expect(earlierTurns(thread.slice(0, 8), 'Turn three: name a number.')).toHaveLength(4);
  });
});
