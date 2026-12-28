import { describe, expect, it, vi } from 'vitest';

describe('state shared by every copy of a module', () => {
  it('is one queue of turns and one live view, even when the module is loaded twice', async () => {
    const first = await import('../live');
    vi.resetModules();
    const second = await import('../live');
    expect(second).not.toBe(first);
    const seen: string[] = [];
    const stop = first.subscribe('tic_shared', (event) => seen.push(event.type));
    const other = await import('../shared');
    const held = other.shared('live.listeners', () => new Map<string, unknown>());
    expect(held.has('tic_shared')).toBe(true);
    expect(second.busy('tic_shared')).toBe(false);
    stop();
  });
});
