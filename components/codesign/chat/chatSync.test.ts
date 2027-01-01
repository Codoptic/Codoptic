/**
 * The chat kept with a design, between this browser and the server, with a stand-in server that applies the chat route's rule
 * (a save based on an older revision is refused with the newer chat) and answers after a delay on a pretend clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Line } from './transcript';
type Message = { role: string; content: string };

const texts = (lines: Line[]) => lines.map((l) => ('text' in l ? l.text : ''));

/** The server: the last 80 lines and 40 messages, and a revision that goes up on each accepted save. */
function standIn(start: { lines?: Line[]; history?: Message[]; revision?: number }, latency: number) {
  const server = { lines: start.lines ?? [], history: start.history ?? [], revision: start.revision ?? 0 };
  const puts: Array<{ texts: string[]; basedOn: number }> = [];
  let lose = 0;
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'PUT') {
      await wait(latency);
      return Response.json({ chat: { lines: server.lines, history: server.history, revision: server.revision } });
    }
    const sent = JSON.parse(String(init.body)) as { chat: { lines: Line[]; history: Message[] }; basedOn: number };
    puts.push({ texts: texts(sent.chat.lines), basedOn: sent.basedOn });
    if (lose > 0) {
      // A save that never arrives: nothing is kept and no answer comes.
      lose -= 1;
      return new Promise<Response>(() => undefined);
    }
    if (server.revision > sent.basedOn) {
      const chat = { lines: server.lines, history: server.history, revision: server.revision };
      await wait(latency);
      return Response.json({ error: 'A newer conversation is saved.', chat }, { status: 409 });
    }
    server.lines = sent.chat.lines.slice(-80);
    server.history = sent.chat.history.slice(-40);
    server.revision = Math.max(server.revision, sent.basedOn) + 1;
    await wait(latency);
    return Response.json({ ok: true, revision: server.revision });
  });
  return {
    server,
    puts,
    fetch,
    loseNext: (n: number) => { lose = n; },
    /** Another browser saves these lines: the server moves to a newer revision. */
    otherBrowserSaves: (lines: Line[]) => {
      server.lines = lines.slice(-80);
      server.revision += 1;
    },
  };
}

/** A streamed reply: the last line is the reply while it is written, and it is updated in place. */
const replyAt = (lines: Line[], text: string): Line[] => {
  const last = lines[lines.length - 1];
  return last?.kind === 'assistant' ? [...lines.slice(0, -1), { kind: 'assistant', text }] : [...lines, { kind: 'assistant', text }];
};

let id = '';
let seq = 0;
beforeEach(() => {
  id = `design-sync-${++seq}`;
  vi.useFakeTimers();
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the chat with the server', () => {
  it('a: one browser, a reply streaming for five seconds while the server takes 1.5 s: two lines saved, not three', async () => {
    const s = standIn({}, 1500);
    vi.stubGlobal('fetch', s.fetch);
    const store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(1600);
    store.changeChat(id, () => ({ since: Date.now(), lines: [{ kind: 'user', text: 'Go' }] }));
    for (let i = 1; i <= 50; i += 1) {
      await vi.advanceTimersByTimeAsync(100);
      store.changeChat(id, (now) => ({ lines: replyAt(now.lines, `part ${i}`) }));
    }
    store.changeChat(id, (now) => ({ since: null, lines: replyAt(now.lines, 'final') }));
    await vi.advanceTimersByTimeAsync(10000);
    expect(texts(store.readChat(id).lines)).toEqual(['Go', 'final']);
    expect(texts(s.server.lines)).toEqual(['Go', 'final']);
  });

  it('b: a server with 80 newer lines, and this browser holding five older ones: the server\'s 80 are shown, nothing added', async () => {
    const serverLines: Line[] = Array.from({ length: 80 }, (_, i) => ({ kind: 'user' as const, text: `m${i + 21}` }));
    const s = standIn({ lines: serverLines, revision: 50 }, 10);
    vi.stubGlobal('fetch', s.fetch);
    localStorage.setItem(`codesign.chat.${id}`, JSON.stringify({ lines: [1, 2, 3, 4, 5].map((i) => ({ kind: 'user', text: `m${i}` })), history: [], revision: 3 }));
    const store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(100);
    const lines = store.readChat(id).lines;
    expect(lines).toHaveLength(80);
    expect(texts(lines)[0]).toBe('m21');
    expect(texts(lines).at(-1)).toBe('m100');
  });

  it('c: a chat of 91 lines in this browser, and one save refused because another browser saved: the new line comes last, in order', async () => {
    const first: Line[] = Array.from({ length: 90 }, (_, i) => ({ kind: 'user' as const, text: `m${i + 1}` }));
    const s = standIn({ lines: first, revision: 5 }, 10);
    vi.stubGlobal('fetch', s.fetch);
    const store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(100);
    // Another browser saves a line after ours: the server is at revision 6 and keeps the last 80.
    s.otherBrowserSaves([...first, { kind: 'user', text: 'X' }]);
    store.changeChat(id, (now) => ({ lines: [...now.lines, { kind: 'user', text: 'm91' }] }));
    await vi.advanceTimersByTimeAsync(5000);
    const lines = texts(store.readChat(id).lines);
    expect(lines.slice(-3)).toEqual(['m90', 'X', 'm91']);
    expect(lines).toHaveLength(81);
    expect(texts(s.server.lines).at(-1)).toBe('m91');
    expect(lines.filter((t) => t === 'm1')).toHaveLength(0);
  });

  it('d: a chat emptied elsewhere does not bring back old words kept here at an older revision', async () => {
    const s = standIn({ lines: [], revision: 9 }, 10);
    vi.stubGlobal('fetch', s.fetch);
    localStorage.setItem(`codesign.chat.${id}`, JSON.stringify({ lines: [{ kind: 'user', text: 'old words' }], history: [], revision: 4 }));
    const store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(100);
    expect(store.readChat(id).lines).toEqual([]);
    store.changeChat(id, (now) => ({ lines: [...now.lines, { kind: 'user', text: 'new' }] }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(texts(s.server.lines)).toEqual(['new']);
  });

  it('a refusal in the middle of a streaming reply leaves the reply as one line, updated in place', async () => {
    const s = standIn({}, 100);
    vi.stubGlobal('fetch', s.fetch);
    const store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(150);
    store.changeChat(id, () => ({ lines: [{ kind: 'user', text: 'Q' }] }));
    await vi.advanceTimersByTimeAsync(300);
    store.changeChat(id, (now) => ({ since: Date.now(), lines: replyAt(now.lines, 'reply 0') }));
    await vi.advanceTimersByTimeAsync(300);
    // Another browser saves a line while the reply is being written here.
    s.otherBrowserSaves([{ kind: 'user', text: 'Q' }, { kind: 'user', text: 'Y' }]);
    for (let i = 1; i <= 30; i += 1) {
      await vi.advanceTimersByTimeAsync(100);
      store.changeChat(id, (now) => ({ lines: replyAt(now.lines, `reply ${i}`) }));
    }
    store.changeChat(id, (now) => ({ since: null, lines: replyAt(now.lines, 'reply 30') }));
    await vi.advanceTimersByTimeAsync(10000);
    const lines = store.readChat(id).lines;
    expect(texts(lines)).toEqual(['Q', 'Y', 'reply 30']);
    expect(lines.filter((l) => l.kind === 'assistant')).toHaveLength(1);
    expect(texts(s.server.lines)).toEqual(['Q', 'Y', 'reply 30']);
  });

  it('the unsent tail survives a reload: it is shown, and the next save sends it', async () => {
    const s = standIn({}, 10);
    vi.stubGlobal('fetch', s.fetch);
    s.loseNext(1);
    let store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(50);
    store.changeChat(id, () => ({ lines: [{ kind: 'user', text: 'U' }] }));
    await vi.advanceTimersByTimeAsync(50);
    expect(s.server.lines).toEqual([]);
    // The page is closed and opened again: the unsent line is in this browser's storage.
    vi.resetModules();
    store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(50);
    expect(texts(store.readChat(id).lines)).toEqual(['U']);
    store.changeChat(id, (now) => ({ lines: [...now.lines, { kind: 'user', text: 'T' }] }));
    await vi.advanceTimersByTimeAsync(50);
    expect(texts(s.server.lines)).toEqual(['U', 'T']);
  });

  it('the same message sent twice stays twice, also when a refusal is merged', async () => {
    const s = standIn({}, 10);
    vi.stubGlobal('fetch', s.fetch);
    const store = await import('./chatStore');
    store.readChat(id);
    await vi.advanceTimersByTimeAsync(50);
    s.otherBrowserSaves([{ kind: 'user', text: 'X' }]);
    store.changeChat(id, (now) => ({ lines: [...now.lines, { kind: 'user', text: 'hi' }, { kind: 'user', text: 'hi' }] }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(texts(s.server.lines)).toEqual(['X', 'hi', 'hi']);
    expect(texts(store.readChat(id).lines)).toEqual(['X', 'hi', 'hi']);
  });
});
