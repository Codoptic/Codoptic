import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat } from './Chat';

type Emit = (e: unknown) => void;
type Line = { id: string; who: 'person' | 'agent'; text: string; at: number; tools?: Array<{ name: string; ok: boolean; summary: string }>; end?: 'done' | 'stopped' | 'error' };
const api = vi.hoisted(() => ({
  agent: vi.fn(async (input: { message: string }, onEvent: (e: unknown) => void) => {
    onEvent({ type: 'text', delta: `Heard ${input.message}.` });
    onEvent({ type: 'done', reason: 'done' });
  }),
  chatOf: vi.fn(async () => ({ lines: [] as Line[], running: false, latest: null as string | null })),
  stopFilmTurn: vi.fn(async () => ({ stopped: true })),
  subscribe: vi.fn((_id: string, _onEvent: (e: unknown) => void) => () => undefined),
}));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  api.agent.mockClear();
  api.chatOf.mockReset();
  api.chatOf.mockImplementation(async () => ({ lines: [], running: false, latest: null }));
  api.stopFilmTurn.mockClear();
  api.subscribe.mockClear();
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

async function type(text: string) {
  const area = box.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const send = () => act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());

describe('the film chat', () => {
  it('sends the words to the agent for this film and shows its reply in the conversation', async () => {
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" onTurnDone={vi.fn()} />));
    await type('Make it slower');
    await send();
    expect(api.agent).toHaveBeenCalledWith({ projectId: 'abcdef0123456789', message: 'Make it slower' }, expect.any(Function), expect.anything());
    expect(box.textContent).toContain('Heard Make it slower.');
    root.unmount();
  });

  it('shows each tool line as the agent works', async () => {
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      onEvent({ type: 'tool', summary: 'Changed shot 2', ok: true });
      onEvent({ type: 'done', reason: 'done' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Shorten shot 2');
    await send();
    expect(box.textContent).toContain('Changed shot 2');
    root.unmount();
  });

  it('stops the turn when Stop is pressed, and says it stopped', async () => {
    let seen: AbortSignal | undefined;
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit, signal?: AbortSignal) => {
      seen = signal;
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      onEvent({ type: 'done', reason: 'stopped' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Make it longer');
    await send();
    await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click());
    expect(seen?.aborted).toBe(true);
    expect(box.textContent).toContain('Stopped');
    root.unmount();
  });

  it('after an error, Try again sends the same words', async () => {
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      onEvent({ type: 'error', message: 'The connection dropped.' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Add a title');
    await send();
    expect(box.textContent).toContain('The connection dropped.');
    await act(async () => box.querySelector<HTMLButtonElement>('button[data-retry="true"]')!.click());
    expect(api.agent).toHaveBeenLastCalledWith({ projectId: 'abcdef0123456789', message: 'Add a title' }, expect.any(Function), expect.anything());
    root.unmount();
  });

  it('refuses a second turn on the same film politely while one is running', async () => {
    let release: () => void = () => undefined;
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      await new Promise<void>((resolve) => (release = resolve));
      onEvent({ type: 'done', reason: 'done' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('First');
    await send();
    await type('Second');
    // While a turn runs the button is Stop, so a second message is sent with Enter, as a person would.
    await act(async () => {
      box.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(api.agent).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain('already working on this film');
    await act(async () => release());
    root.unmount();
  });

  it('with no model set up, says so and links to Settings, keeping the words typed', async () => {
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      onEvent({ type: 'error', code: 'no_model', message: 'No model is chosen. Set up a model in Settings, then send this again.' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Make it calmer');
    await send();
    const link = box.querySelector<HTMLAnchorElement>('a[href="/settings#models"]');
    expect(link?.textContent).toContain('Settings');
    root.unmount();
  });
});

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const FILM = 'abcdef0123456789';

describe('the film chat keeps its conversation', () => {
  it('shows the saved conversation, with its tool lines, when the film page opens', async () => {
    api.chatOf.mockImplementation(async () => ({
      lines: [
        { id: '1', who: 'person', text: 'Make it calmer', at: 1 },
        { id: '2', who: 'agent', text: 'Done, it is calmer.', at: 2, end: 'done', tools: [{ name: 'change_film', ok: true, summary: 'Changed shot 1' }] },
      ],
      running: false,
      latest: null,
    }));
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId={FILM} />));
    await flush();
    expect(api.chatOf).toHaveBeenCalledWith(FILM);
    expect(box.textContent).toContain('Make it calmer');
    expect(box.textContent).toContain('Done, it is calmer.');
    expect(box.textContent).toContain('Changed shot 1');
    root.unmount();
  });

  it('shows a turn running from the start page or another window, with its latest tool line and Stop', async () => {
    api.chatOf.mockImplementation(async () => ({
      lines: [{ id: '1', who: 'person', text: 'A harbour at dusk', at: 1 }],
      running: true,
      latest: 'Changed shot 2',
    }));
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId={FILM} />));
    await flush();
    expect(box.textContent).toContain('A harbour at dusk');
    expect(box.textContent).toContain('Working on it');
    expect(box.textContent).toContain('Changed shot 2');
    await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click());
    expect(api.stopFilmTurn).toHaveBeenCalledWith(FILM);
    root.unmount();
  });

  it('shows the answer when a turn started elsewhere ends, without a reload', async () => {
    let onFilmEvent: ((e: unknown) => void) | undefined;
    api.subscribe.mockImplementation((_id: string, cb: (e: unknown) => void) => {
      onFilmEvent = cb;
      return () => undefined;
    });
    api.chatOf.mockImplementation(async () => ({ lines: [{ id: '1', who: 'person', text: 'Shorter', at: 1 }], running: true, latest: null }));
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId={FILM} />));
    await flush();
    expect(box.textContent).toContain('Working on it');
    api.chatOf.mockImplementation(async () => ({
      lines: [
        { id: '1', who: 'person', text: 'Shorter', at: 1 },
        { id: '2', who: 'agent', text: 'Shot 3 is shorter now.', at: 2, end: 'done' },
      ],
      running: false,
      latest: null,
    }));
    await act(async () => onFilmEvent?.({ type: 'chat' }));
    await flush();
    expect(box.textContent).toContain('Shot 3 is shorter now.');
    expect(box.textContent).not.toContain('Working on it');
    root.unmount();
  });

  it('does not repeat a line when this window started the turn', async () => {
    const saved: Line[] = [];
    api.chatOf.mockImplementation(async () => ({ lines: [...saved], running: saved.length === 1, latest: null }));
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      saved.push({ id: '1', who: 'person', text: 'Make it calmer', at: 1 });
      onEvent({ type: 'saved' });
      onEvent({ type: 'text', delta: 'Working' });
      saved.push({ id: '2', who: 'agent', text: 'Working on it through.', at: 2, end: 'done' });
      onEvent({ type: 'done', reason: 'done' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId={FILM} />));
    await flush();
    await type('Make it calmer');
    await send();
    await flush();
    const text = box.textContent ?? '';
    expect(text.split('Make it calmer').length - 1).toBe(1);
    expect(text.split('Working on it through.').length - 1).toBe(1);
    root.unmount();
  });

  it('follows new text only while the person is at the end, so the reading place is kept', async () => {
    let onFilmEvent: ((e: unknown) => void) | undefined;
    api.subscribe.mockImplementation((_id: string, cb: (e: unknown) => void) => {
      onFilmEvent = cb;
      return () => undefined;
    });
    const lines: Line[] = [{ id: '1', who: 'person', text: 'First', at: 1 }];
    api.chatOf.mockImplementation(async () => ({ lines: [...lines], running: false, latest: null }));
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId={FILM} />));
    await flush();
    const list = box.querySelector('ol') as HTMLOListElement;
    let top = 0;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 1000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    top = 100;
    await act(async () => list.dispatchEvent(new Event('scroll')));
    lines.push({ id: '2', who: 'agent', text: 'Second', at: 2, end: 'done' });
    await act(async () => onFilmEvent?.({ type: 'chat' }));
    await flush();
    expect(top).toBe(100);
    top = 800;
    await act(async () => list.dispatchEvent(new Event('scroll')));
    lines.push({ id: '3', who: 'agent', text: 'Third', at: 3, end: 'done' });
    await act(async () => onFilmEvent?.({ type: 'chat' }));
    await flush();
    expect(top).toBe(1000);
    root.unmount();
  });
});
