// @vitest-environment node
/**
 * A memory call makes the conversation private only when it really holds private words: its own private flag, or a conversation
 * that is already private. Saving or repeating a fact that is stored as private does not, so a goal is not moved to the local
 * model by a memory call that read nothing private.
 */
import { describe, expect, it } from 'vitest';
import { useStateDir } from './adversary-harness';
import { coreTools } from '../tools/core';
import { updateState } from '../store';
import type { MemoryItem } from '../types';

useStateDir();

const remember = (ticId: string, input: Record<string, unknown>, privateChat = false) => {
  const tool = coreTools().find((item) => item.spec.name === 'remember')!;
  return tool.run(input, { ticId, private: privateChat, incognito: false } as never);
};

describe('a memory call does not make a conversation private by itself', () => {
  it('saving a plain fact in a plain conversation is not a private read', async () => {
    const result = await remember('tic_remember_plain', { text: 'Ana is my accountant' });
    expect(result.private).not.toBe(true);
  });

  it('repeating a fact that is stored as private does not mark this conversation private', async () => {
    const id = 'tic_remember_dupe';
    await updateState(id, (state) => {
      const stored: MemoryItem = { id: 'm_private', text: 'Ana is my accountant', at: 1, origin: 'tic', private: true };
      state.memory.push(stored);
    });
    const result = await remember(id, { text: 'Ana is my accountant' });
    expect(result.private).not.toBe(true);
  });

  it('a fact the person said came from their mail is still private, and marks the conversation', async () => {
    const result = await remember('tic_remember_mail', { text: 'Ana is my accountant', private: true });
    expect(result.private).toBe(true);
  });
});
