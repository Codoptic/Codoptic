import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { buildWorkState, structuredCompactSummary } from '../compactionEngine';
import { CodeAgentLoop } from '../codeAgentLoop';

// Past 400 messages the oldest are folded into one message. The folded text carries no tool calls, so the work
// state (edits, commands, rejections) must travel with it, or the next compaction says nothing was edited.

const call = (id: string, name: string, input: Record<string, unknown>): ChatMessage => ({ role: 'assistant', content: '', toolCalls: [{ id, name, input }] });
const result = (id: string, content: string, refused?: 'rejected'): ChatMessage => ({
  role: 'tool',
  content: '',
  toolResults: [{ toolCallId: id, content, isError: false, ...(refused ? { refused } : {}) }],
});

/** Fold the oldest messages the way the loop does once the thread passes its limit. */
function fold(loop: CodeAgentLoop): void {
  (loop as unknown as { foldOldestMessages(): void }).foldOldestMessages();
}

function filler(from: number, count: number): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let i = from; i < from + count; i += 1) out.push(call(`f${i}`, 'read_file', { path: `src/f${i}.ts` }), result(`f${i}`, 'body'));
  return out;
}

describe('folding keeps the working state of the messages it replaces', () => {
  it('keeps edits, commands and rejections after a fold, and across a second fold', () => {
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Add backorder support to the inventory module.');
    loop.messages.push(
      call('e1', 'edit_file', { edits: [{ path: 'src/inventory.ts', search: 'a', replace: 'b', reason: 'r' }] }),
      result('e1', 'applied'),
      call('t1', 'run_command', { command: 'npm test' }),
      result('t1', 'ok\n6 passing'),
      call('r1', 'create_files', { files: [{ path: 'src/secret.ts', content: 'x' }] }),
      result('r1', 'refused', 'rejected'),
      ...filler(0, 420),
    );
    fold(loop);
    expect(loop.messages.length).toBeLessThan(260);
    const after = buildWorkState(loop.messages);
    expect(after.editedFiles).toEqual(['src/inventory.ts']);
    expect(after.commands.map((item) => item.command)).toContain('npm test');
    expect(after.rejections).toContain('create_files src/secret.ts');
    expect(after.validationPassed).toBe(true);
    expect(structuredCompactSummary({ task: 't', workState: after })).toContain('Edited so far: src/inventory.ts');

    loop.messages.push(...filler(420, 420));
    fold(loop);
    const later = buildWorkState(loop.messages);
    expect(later.editedFiles).toEqual(['src/inventory.ts']);
    expect(later.commands.map((item) => item.command)).toContain('npm test');
    expect(later.rejections).toContain('create_files src/secret.ts');
  });
});
