import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { threadDigest, type TurnMark } from '../sessionThreadStore';

// A saved conversation keeps the position of each person's message (its turn mark). A resumed run adds the project memory,
// which must not move those positions: going back to, editing or branching from an earlier message depends on them.
const MEMORY_NOW = 'Project memories: none found.\nUse the billing ledger.';
const MEMORY_OLD = 'Project memories: none found.\nUse the old ledger.';

function turn(n: number): ChatMessage[] {
  return [
    { role: 'assistant', content: `Working on ${n}.`, toolCalls: [{ id: `c${n}`, name: 'read_file', input: { path: 'a.ts' } }] },
    { role: 'tool', content: '', toolResults: [{ toolCallId: `c${n}`, content: 'ok' }] },
    { role: 'assistant', content: `Done ${n}.` },
  ];
}

/** A saved thread: a system contract, three person messages with their replies, and the marks of those messages. */
function savedThread(extra: ChatMessage[] = []): { messages: ChatMessage[]; marks: TurnMark[] } {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'System contract.' },
    { role: 'user', content: 'Task: fix the invoice totals' },
    ...turn(1),
    { role: 'user', content: 'Second request' },
    ...turn(2),
    { role: 'user', content: 'Third request' },
    ...turn(3),
    ...extra,
  ];
  const marks = [
    { ordinal: 1, index: 1, digest: threadDigest('Task: fix the invoice totals') },
    { ordinal: 2, index: 5, digest: threadDigest('Second request') },
    { ordinal: 3, index: 9, digest: threadDigest('Third request') },
  ];
  return { messages, marks };
}

function expectMarksLineUp(messages: ChatMessage[], marks: TurnMark[]): void {
  for (const mark of marks) {
    expect(messages[mark.index]?.role).toBe('user');
    expect(threadDigest(messages[mark.index]!.content)).toBe(mark.digest);
  }
}

describe('resuming a saved conversation with project memory', () => {
  it('keeps every turn mark in place when the thread has no memory block yet', () => {
    const { messages: saved, marks } = savedThread();
    const loop = new CodeAgentLoop();
    loop.importThread(saved);
    loop.setMemoryBlock(MEMORY_NOW);
    loop.appendUserMessage('Fourth request');
    const after = loop.exportThread();
    expectMarksLineUp(after, marks);
    // Cutting back to the second message leaves what main leaves: the thread before that message, unchanged.
    expect(after.slice(0, marks[1]!.index)).toEqual(saved.slice(0, marks[1]!.index));
  });

  it('keeps every turn mark in place when the thread already has a memory block', () => {
    const { messages: saved, marks } = savedThread([{ role: 'user', harness: 'reload', content: MEMORY_OLD }]);
    const loop = new CodeAgentLoop();
    loop.importThread(saved);
    loop.setMemoryBlock(MEMORY_NOW);
    loop.appendUserMessage('Fourth request');
    const after = loop.exportThread();
    expectMarksLineUp(after, marks);
    expect(after.filter((message) => message.content.includes('billing ledger'))).toHaveLength(1);
    expect(after.some((message) => message.content.includes('old ledger'))).toBe(false);
    expect(after.slice(0, marks[1]!.index)).toEqual(saved.slice(0, marks[1]!.index));
  });
});
