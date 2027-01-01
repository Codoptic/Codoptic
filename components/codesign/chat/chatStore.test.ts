import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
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
});
