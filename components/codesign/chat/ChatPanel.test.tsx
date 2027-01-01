import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatPanel } from './ChatPanel';
import type { ChatPanelProps } from './props';
import { TurnBody } from '@/lib/codesign/agent/turnBody';
import { useDiagramStore } from '@/lib/state/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let design = 0;
let keptChat: { lines: unknown[]; history: unknown[] } = { lines: [], history: [] };
let id = '';
const asked: Array<{ message: string; history: unknown[] }> = [];
/** Finishes the turn in hand with these events. */
let answer: (...events: object[]) => Promise<void>;

beforeEach(() => {
  // A conversation is kept per design, so each test has a design of its own.
  id = String(++design).padStart(16, '0');
  sessionStorage.clear();
  asked.length = 0;
  keptChat = { lines: [], history: [] };
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
    // The conversation's own saves and loads go to the chat route: they are not asks of the agent.
    // The chat route keeps what it accepts, so a reload reads back what a save sent.
    if (String(url).includes('/chat')) {
      if (init.method === 'PUT') {
        keptChat = JSON.parse(String(init.body)).chat;
        return Promise.resolve(Response.json({ ok: true, revision: 1 }));
      }
      return Promise.resolve(Response.json({ chat: { ...keptChat, revision: 1 } }));
    }
    asked.push(JSON.parse(String(init.body)));
    return new Promise<Response>((ok) => {
      answer = (...events) => act(async () => {
        ok(new Response(events.map((e) => `${JSON.stringify(e)}\n`).join('')));
        await new Promise((r) => setTimeout(r, 20));
      });
    });
  }));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (props: Partial<ChatPanelProps> = {}) => act(async () => root.render(<ChatPanel designId={id} scope={() => ({})} {...props} />));
const hide = () => act(async () => root.render(null));
const box = () => host.querySelector('textarea')!;

describe('the design chat', () => {
  it('sends the words from Start designing once, and says it is working', async () => {
    const draft = { text: 'A poster for a bakery', nonce: 1, send: true };
    await show({ draft });
    expect(asked.map((a) => a.message)).toEqual(['A poster for a bakery']);
    expect(host.textContent).toContain('Working on it');
    expect(box().value).toBe('');
    // Another tab of the panel is opened and closed again while it works.
    await hide();
    await show({ draft });
    expect(asked).toHaveLength(1);
    expect(host.textContent).toContain('Working on it');
    await answer({ type: 'reply', text: 'Here is the poster.' }, { type: 'done', reason: 'answered', text: '' });
    expect(host.textContent).toContain('Here is the poster.');
    expect(host.textContent).not.toContain('Working on it');
  });

  it('sends only what the agent route takes, whatever the editor knows', async () => {
    // Every message with a board selected was refused with a 400: the board's kind went with it, and the route takes no such field (31 Dec 2026).
    const scope = () => ({ boardId: 'board-1', selectedId: 'el-1', lastSeenRevision: 3, kind: 'Poster', boardKind: 'poster', boardEmpty: true });
    useDiagramStore.getState().setProvider({ provider: 'nvidia', model: 'nvidia/some-model' });
    await show({ scope, draft: { text: 'A poster', nonce: 1, send: true } });
    expect(TurnBody.safeParse(asked[0]).error).toBeUndefined();
    expect(asked[0]).toMatchObject({ boardId: 'board-1', selectedId: 'el-1', lastSeenRevision: 3, kind: 'Poster', providerId: 'nvidia', model: 'nvidia/some-model' });
  });

  it('gives the words back with the reason when the agent cannot start', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'The message is missing or too long.' }, { status: 400 })));
    await show({ draft: { text: 'A poster', nonce: 1, send: true } });
    expect(host.textContent).toContain('The message is missing or too long.');
    expect(box().value).toBe('A poster');
  });

  it('only fills the box with words the person has not sent', async () => {
    await show({ draft: { text: 'Fix the heading', nonce: 1 } });
    expect(asked).toHaveLength(0);
    expect(box().value).toBe('Fix the heading');
  });

  it('keeps the conversation when the panel closes during a turn', async () => {
    await show({ draft: { text: 'A poster', nonce: 1, send: true } });
    await hide();
    await answer({ type: 'reply', text: 'Done while you looked at Layers.' }, { type: 'done', reason: 'answered', text: '' });
    await show();
    expect(host.textContent).toContain('A poster');
    expect(host.textContent).toContain('Done while you looked at Layers.');
    await show({ draft: { text: 'Now in blue', nonce: 2, send: true } });
    expect(asked[1]!.history).toEqual([{ role: 'user', content: 'A poster' }, { role: 'assistant', content: 'Done while you looked at Layers.' }]);
  });

  it('says a model is needed, with a way to add one, and gives the words back', async () => {
    await show({ draft: { text: 'A poster', nonce: 1, send: true } });
    await answer({ type: 'done', reason: 'error', text: '', code: 'no_model', message: 'Codesign needs a model.' });
    expect(host.textContent).toContain('Codesign needs a model.');
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/settings#models');
    expect(box().value).toBe('A poster');
  });
});
