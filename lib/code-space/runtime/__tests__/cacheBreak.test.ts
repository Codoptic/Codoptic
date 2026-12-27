import { describe, expect, it } from 'vitest';
import { cacheBreakOf, promptSnapshot } from '../cacheBreak';

const system = { role: 'system', content: 'You are the agent.' };
const user = { role: 'user', content: 'Fix the bug.' };
const reply = { role: 'assistant', content: 'Reading it.' };
const tools = [{ name: 'read_file', description: 'Reads a file.' }];

describe('prompt snapshot', () => {
  it('hashes the system prompt, the tools and each earlier message apart', () => {
    const snap = promptSnapshot([system, user], tools);
    expect(snap.messages).toHaveLength(1);
    expect(snap.system).not.toBe(promptSnapshot([{ ...system, content: 'Other.' }, user], tools).system);
    expect(snap.tools).not.toBe(promptSnapshot([system, user], []).tools);
    expect(snap.messages).toEqual(promptSnapshot([system, user, reply], tools).messages.slice(0, 1));
  });
});

describe('cache break', () => {
  const before = { ...promptSnapshot([system, user], tools), cachedTokens: 4000 };

  it('is not reported while the cache still serves most of the prompt', () => {
    const now = { ...promptSnapshot([system, user, reply], tools), cachedTokens: 3000 };
    expect(cacheBreakOf(before, now)).toBeUndefined();
  });

  it('is not reported when the earlier turn gave no cache figure to compare with', () => {
    const now = { ...promptSnapshot([system, user, reply], tools), cachedTokens: 0 };
    expect(cacheBreakOf({ ...before, cachedTokens: undefined }, now)).toBeUndefined();
  });

  it('records an empty change list when the cache is lost although nothing earlier changed', () => {
    const now = { ...promptSnapshot([system, user, reply], tools), cachedTokens: 0 };
    expect(cacheBreakOf(before, now)).toEqual({ changed: [] });
  });

  it('names the system prompt when it changed', () => {
    const now = { ...promptSnapshot([{ ...system, content: 'Changed.' }, user, reply], tools), cachedTokens: 0 };
    expect(cacheBreakOf(before, now)).toEqual({ changed: ['system prompt'] });
  });

  it('names the tools when the tool list changed', () => {
    const now = { ...promptSnapshot([system, user, reply], []), cachedTokens: 0 };
    expect(cacheBreakOf(before, now)).toEqual({ changed: ['tools'] });
  });

  it('names earlier messages when compaction rewrote them', () => {
    const now = { ...promptSnapshot([system, { role: 'user', content: 'Summary.' }, reply], tools), cachedTokens: 0 };
    expect(cacheBreakOf(before, now)).toEqual({ changed: ['earlier messages'] });
  });
});
