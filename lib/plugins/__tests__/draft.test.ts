import { describe, expect, it } from 'vitest';
import { ASK_KEY, stageAsk, takeAsk } from '../draft';

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe('staged asks', () => {
  it('hands the words to the matching page once, then clears them', () => {
    const store = memory();
    stageAsk('tic', 'Find my slowest queries', store);
    expect(takeAsk('code', store)).toBeNull();
    expect(takeAsk('tic', store)).toBe('Find my slowest queries');
    expect(takeAsk('tic', store)).toBeNull();
  });

  it('ignores a value that is not a staged ask', () => {
    const store = memory();
    store.setItem(ASK_KEY, '{not json');
    expect(takeAsk('tic', store)).toBeNull();
    expect(store.getItem(ASK_KEY)).toBeNull();
  });
});
