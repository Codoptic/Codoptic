import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.resetModules();
  // The design's own copy on the server: answered, so the store never goes to the network in tests.
  // A stand-in server that keeps what it accepts, so a reload reads back what a save sent.
  let kept = { lines: [] as unknown[], history: [] as unknown[] };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      kept = JSON.parse(String(init.body)).chat;
      return Response.json({ ok: true, revision: 1 });
    }
    return Response.json({ chat: { ...kept, revision: 1 } });
  }));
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
    // Saves are counted as requests to the chat route: a save is what the server receives, and the gap is between those.
    const puts: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') puts.push(Date.now());
      return Response.json({ ok: true, revision: puts.length, chat: { lines: [], history: [] } });
    }));
    const writes = () => puts.length;
    store.changeChat('design-streamed', () => ({ since: Date.now(), lines: [{ kind: 'user', text: 'Go' }] }));
    expect(writes()).toBe(1);
    for (let i = 0; i < 50; i += 1) {
      store.changeChat('design-streamed', (now) => ({ lines: [...now.lines, { kind: 'assistant', text: `word ${i}` }] }));
    }
    expect(writes()).toBe(1);
    // The first save is answered, then the changes made while it was on its way go out after the gap.
    await vi.advanceTimersByTimeAsync(1);
    expect(writes()).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(writes()).toBe(2);
    store.changeChat('design-streamed', () => ({ since: null }));
    await vi.advanceTimersByTimeAsync(1);
    expect(writes()).toBe(3);
  });

  it('shows the server copy when it is newer than this browser\'s, and keeps what was typed before the answer came', async () => {
    const server = Array.from({ length: 20 }, (_, i) => ({ kind: 'user', text: `line ${i}` }));
    // The first save is refused, as a server that is a revision ahead would refuse it; the merged save is accepted.
    let saves = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        saves += 1;
        if (saves === 1) return Response.json({ error: 'A newer conversation is saved.', chat: { lines: server, history: [], revision: 5 } }, { status: 409 });
        return Response.json({ ok: true, revision: 6 });
      }
      return Response.json({ chat: { lines: server, history: [], revision: 5 } });
    }));
    const key = 'codesign.chat.design-newer';
    localStorage.setItem(key, JSON.stringify({ lines: server.slice(0, 2), history: [], revision: 1 }));
    const store = await import('./chatStore');
    store.changeChat('design-newer', (now) => ({ lines: [...now.lines, { kind: 'user', text: 'typed early' }] }));
    await new Promise((r) => setTimeout(r, 20));
    const lines = store.readChat('design-newer').lines;
    expect(lines.slice(0, 20)).toEqual(server);
    expect(lines.at(-1)).toEqual({ kind: 'user', text: 'typed early' });
    expect(lines).toHaveLength(21);
    // The send of the early message was saved on top of revision 5, so the page now knows 6.
    expect(store.readChat('design-newer').revision).toBe(6);
  });

  it('never replaces a newer chat on the server: a refused write is merged with it and sent again', async () => {
    const bodies: Array<{ chat: { lines: unknown[] }; basedOn: number }> = [];
    const newer = [{ kind: 'user', text: 'from the other browser' }];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return Response.json({ chat: { lines: [], history: [] } });
      const sent = JSON.parse(String(init.body));
      bodies.push(sent);
      if (bodies.length === 1) return Response.json({ error: 'A newer conversation is saved.', chat: { lines: newer, history: [], revision: 3 } }, { status: 409 });
      return Response.json({ ok: true, revision: 4 });
    }));
    const store = await import('./chatStore');
    store.changeChat('design-conflict', () => ({ lines: [{ kind: 'user', text: 'from this browser' }] }));
    await new Promise((r) => setTimeout(r, 20));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.basedOn).toBe(3);
    expect(bodies[1]!.chat.lines).toEqual([...newer, { kind: 'user', text: 'from this browser' }]);
    expect(store.readChat('design-conflict').revision).toBe(4);
  });
});
