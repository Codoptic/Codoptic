import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
  // The design's own copy on the server: answered, so the store never goes to the network in tests.
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, chat: { lines: [], history: [] } })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('chat kept with a design', () => {
  it('keeps the conversation after a reload or in a new tab, so a new page reads it back', async () => {
    const first = await import('./chatStore');
    first.changeChat('design-a', () => ({
      lines: [{ kind: 'user', text: 'Make the heading blue' }, { kind: 'assistant', text: 'Done.' }],
      history: [{ role: 'user', content: 'Make the heading blue' }, { role: 'assistant', content: 'Done.' }],
    }));
    // A reload or a new tab starts the module again with nothing in memory, and a new tab has no session storage.
    vi.resetModules();
    sessionStorage.clear();
    const second = await import('./chatStore');
    const state = second.readChat('design-a');
    expect(state.lines.map((l) => l.kind)).toEqual(['user', 'assistant']);
    expect(state.history[0]?.content).toBe('Make the heading blue');
  });

  it('keeps each design its own chat', async () => {
    const store = await import('./chatStore');
    store.changeChat('design-a', () => ({ lines: [{ kind: 'user', text: 'A' }] }));
    expect(store.readChat('design-b').lines).toEqual([]);
  });

  it('keeps a message sent while a turn runs, before the turn ends', async () => {
    const first = await import('./chatStore');
    first.changeChat('design-c', () => ({ lines: [{ kind: 'user', text: 'Still running' }], since: Date.now() }));
    vi.resetModules();
    const second = await import('./chatStore');
    expect(second.readChat('design-c').lines[0]).toEqual({ kind: 'user', text: 'Still running' });
  });

  it('writes while a reply streams at most every two seconds, and at the start and end of a turn', async () => {
    vi.useFakeTimers();
    const store = await import('./chatStore');
    const spy = vi.spyOn(localStorage, 'setItem');
    const key = 'codesign.chat.design-streamed';
    const writes = () => spy.mock.calls.filter((c) => c[0] === key).length;
    store.changeChat('design-streamed', () => ({ since: Date.now(), lines: [{ kind: 'user', text: 'Go' }] }));
    expect(writes()).toBe(1);
    for (let i = 0; i < 50; i += 1) {
      store.changeChat('design-streamed', (now) => ({ lines: [...now.lines, { kind: 'assistant', text: `word ${i}` }] }));
    }
    expect(writes()).toBe(1);
    vi.advanceTimersByTime(2000);
    expect(writes()).toBe(2);
    store.changeChat('design-streamed', () => ({ since: null }));
    expect(writes()).toBe(3);
    spy.mockRestore();
  });
});
