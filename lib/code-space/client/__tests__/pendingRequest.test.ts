import { describe, expect, it } from 'vitest';
import { PENDING_MAX_AGE_MS, storePendingRequest, takePendingRequest } from '../pendingRequest';

function memoryStore(): Storage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => void data.delete(key),
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

const NOW = 1_800_000_000_000;

describe('the request handed from Codesign to Code Space', () => {
  it('keeps the project and the words, and gives them once', () => {
    const store = memoryStore();
    expect(storePendingRequest(store, '/Users/someone/Projects/app', 'Build the login screen', NOW)).toBe(true);
    expect(takePendingRequest(store, NOW + 1000)).toEqual({ projectPath: '/Users/someone/Projects/app', request: 'Build the login screen', createdAt: NOW });
    expect(takePendingRequest(store, NOW + 2000)).toBeNull();
  });

  it('drops a request that is too old', () => {
    const store = memoryStore();
    storePendingRequest(store, '/a', 'old', NOW);
    expect(takePendingRequest(store, NOW + PENDING_MAX_AGE_MS + 1)).toBeNull();
  });

  it('ignores anything that is not a request', () => {
    const store = memoryStore();
    store.setItem('codoptic:pending-request', '{"projectPath": 3}');
    expect(takePendingRequest(store, NOW)).toBeNull();
    store.setItem('codoptic:pending-request', 'not json');
    expect(takePendingRequest(store, NOW)).toBeNull();
  });

  it('does nothing without a store or without a folder', () => {
    expect(storePendingRequest(undefined, '/a', 'x', NOW)).toBe(false);
    expect(storePendingRequest(memoryStore(), '  ', 'x', NOW)).toBe(false);
    expect(takePendingRequest(undefined, NOW)).toBeNull();
  });
});
