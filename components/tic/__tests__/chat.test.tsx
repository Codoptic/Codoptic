// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The dialog is a native <dialog>, which the test browser does not open as a modal: a plain panel shows its contents instead.
vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));

import { TicScreen } from '../TicScreen';
import { STALL_MS } from '../liveState';
import { readDraft } from '../drafts';
import { typeInBox, wordsIn } from '@/components/composer/__tests__/box';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tic = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 };
const quiet = { briefAt: null, checkin: null, quiet: { from: '21:00', to: '07:00' }, watches: [] };
const DAY = 86_400_000;

function viewOf(over: Record<string, unknown> = {}) {
  return { tics: [tic], tic, entries: [], approvals: [], tasks: [], memory: [], rules: [], routines: [], history: [], settings: quiet, busy: false, private: false, activity: [], ...over };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let streamUrls: string[] = [];
let streamFrames: string[] = [];
let view: ReturnType<typeof viewOf>;
let reply: Record<string, unknown>;
let history: Record<string, unknown[]>;
let container: HTMLDivElement;
let root: Root;

/** A stream that delivers the given frames and then stays open, as the server does while Tic is busy. */
function openStream(frames: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function respond(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  if (url.includes('stream=1')) {
    streamUrls.push(url);
    return openStream(streamFrames);
  }
  if (url.includes('conversation=')) {
    const id = new URL(url, 'http://x').searchParams.get('conversation') ?? '';
    return { ok: true, status: 200, json: async () => ({ entries: history[id] ?? [] }) } as unknown as Response;
  }
  calls.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
  const body = method === 'GET' ? view : reply;
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

async function render(props: Partial<React.ComponentProps<typeof TicScreen>> = {}) {
  await act(async () => {
    root.render(<TicScreen endpoint="/api/tic" {...props} />);
  });
}

const button = (label: string) => Array.from(container.querySelectorAll('button')).find((item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label) as HTMLButtonElement | undefined;
const textOf = () => container.textContent ?? '';
const box = () => container.querySelector('[data-testid="tic-editor"]') as HTMLElement;
const posts = () => calls.filter((call) => call.method === 'POST');
const settle = async (ms = 20) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
};

const submit = async () => {
  await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};

beforeEach(() => {
  calls = [];
  streamUrls = [];
  streamFrames = [];
  view = viewOf();
  reply = { ok: true };
  history = {};
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => respond(url, init)));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  window.localStorage.clear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Tic face and status', () => {
  it('shows the face in the header with a few words of status, and the greeting on an empty thread', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 28, 9, 0));
    await render();
    expect(container.querySelector('header svg[data-state="idle"]')).toBeTruthy();
    expect(textOf()).toContain('Ready');
    expect(container.querySelector('svg[aria-label="Tic is ready"]')).toBeTruthy();
    expect(textOf()).toContain('Good morning.');
  });

  it('shows paused as asleep and says so', async () => {
    view = viewOf({ settings: { ...quiet, paused: true } });
    await render();
    expect(container.querySelector('header svg[data-state="asleep"]')).toBeTruthy();
    expect(textOf()).toContain('Paused');
  });

  it('shows asking when an approval waits', async () => {
    view = viewOf({ approvals: [{ id: 'ap_1', tool: 'x', kind: 'send', preview: 'p', why: 'w', canRemember: false, status: 'waiting' }] });
    await render();
    expect(container.querySelector('header svg[data-state="asking"]')).toBeTruthy();
  });

  it('uses the look chosen in settings', async () => {
    view = viewOf({ settings: { ...quiet, look: 'orbit' } });
    await render();
    expect(container.querySelector('header svg[data-look="orbit"]')).toBeTruthy();
  });
});

describe('streaming and live steps', () => {
  it('shows the reply as it is written, with its steps in plain words', async () => {
    view = viewOf({ busy: true, live: { turn: 't1', text: 'Hello there', startedAt: 1, steps: [{ id: 's1', tool: 'gmail_search', done: true }, { id: 's2', tool: 'browse_read', done: false }] } });
    await render();
    expect(textOf()).toContain('Hello there');
    const steps = container.querySelector('ol[aria-label="What Tic is doing"]');
    expect(steps?.textContent).toContain('Searched email, done');
    expect(steps?.textContent).toContain('Read a web page, in progress');
    expect(container.querySelector('header svg[data-state="working"]')).toBeTruthy();
    expect(textOf()).toContain('Working');
  });

  it('opens the stream while busy and adds streamed words in place', async () => {
    view = viewOf({ busy: true });
    streamFrames = [
      `data: ${JSON.stringify({ type: 'delta', turn: 't1', at: 0, text: 'Hel' })}\n\n`,
      ': keepalive\n\n',
      `data: ${JSON.stringify({ type: 'delta', turn: 't1', at: 3, text: 'lo' })}\n\n`,
    ];
    await render();
    await settle();
    expect(streamUrls[0]).toBe('/api/tic?tic=tic_1&stream=1');
    expect(textOf()).toContain('Hello');
  });

  it('marks the reply as taking a while after 45 seconds with no progress, and offers Stop', async () => {
    vi.useFakeTimers();
    view = viewOf({ busy: true });
    await render();
    expect(textOf()).not.toContain('is taking a while');
    await act(async () => { await vi.advanceTimersByTimeAsync(STALL_MS + 100); });
    expect(textOf()).toContain('Tic is taking a while');
    const stop = Array.from(container.querySelectorAll('button')).find((item) => item.getAttribute('aria-label') === 'Stop');
    expect(stop).toBeTruthy();
    await act(async () => { stop!.click(); });
    expect(posts().find((call) => call.body?.do === 'stop')).toBeTruthy();
  });
});

describe('sending', () => {
  it('shows a message as sending, and sends it while Tic is busy into the queue', async () => {
    view = viewOf({ busy: true });
    reply = { ok: true, queued: true };
    await render();
    await act(async () => { typeInBox(box(), 'Also check the bus'); });
    await submit();
    expect(posts()[0]?.body).toEqual({ do: 'say', tic: 'tic_1', text: 'Also check the bus', clientId: expect.stringMatching(/^pending-/) });
    expect(wordsIn(box())).toBe('');
  });

  it('lists queued messages with a remove button that takes one back', async () => {
    view = viewOf({ busy: true, queued: [{ id: 'q1', text: 'Also check the bus', at: Date.now(), via: 'phone' }] });
    await render();
    expect(textOf()).toContain('Queued. Sent when Tic finishes.');
    await act(async () => { button('Remove queued message: Also check the bus')!.click(); });
    expect(posts().find((call) => call.body?.do === 'unqueue')?.body).toEqual({ do: 'unqueue', tic: 'tic_1', id: 'q1' });
  });

  it('puts the words back in the box and offers Try again when Tic does not take them', async () => {
    reply = { ok: false, error: 'Tic is not reachable.' };
    await render();
    await act(async () => { typeInBox(box(), 'Hello'); });
    await submit();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Not sent. Tic is not reachable.');
    expect(alert?.textContent).toContain('Your words are back in the box.');
    expect(wordsIn(box())).toBe('Hello');
    reply = { ok: true };
    await act(async () => { button('Try again')!.click(); });
    expect(posts().filter((call) => call.body?.do === 'say').map((call) => call.body?.text)).toEqual(['Hello', 'Hello']);
    expect(wordsIn(box())).toBe('');
  });

  it('puts an own message back in the box with Edit', async () => {
    view = viewOf({ entries: [{ id: 'e1', at: Date.now(), role: 'you', text: 'Remind me at 5' }] });
    await render();
    await act(async () => { button('Edit this message')!.click(); });
    expect(wordsIn(box())).toBe('Remind me at 5');
  });

  it('offers Try again on the newest reply, which sends the message before it again', async () => {
    view = viewOf({ entries: [
      { id: 'e1', at: Date.now(), role: 'you', text: 'What is due?' },
      { id: 'e2', at: Date.now(), role: 'tic', text: 'The power bill.' },
    ] });
    await render();
    await act(async () => { button('Try again')!.click(); });
    expect(posts()[0]?.body).toEqual({ do: 'say', tic: 'tic_1', text: 'What is due?', clientId: expect.stringMatching(/^pending-/) });
  });

  it('keeps an unsent draft for each Tic', async () => {
    await render();
    await act(async () => { typeInBox(box(), 'Half a thought'); });
    expect(readDraft('tic_1')).toBe('Half a thought');
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(wordsIn(box())).toBe('Half a thought');
  });
});

describe('the thread', () => {
  it('has Copy on every reply and says who spoke', async () => {
    view = viewOf({ entries: [{ id: 'e1', at: Date.now(), role: 'tic', text: 'Hello' }] });
    await render();
    expect(button('Copy reply')).toBeTruthy();
    expect(textOf()).toContain('Tic said: ');
  });

  it('shows a day break where the day changes', async () => {
    view = viewOf({ entries: [
      { id: 'e1', at: Date.now() - DAY, role: 'you', text: 'Earlier' },
      { id: 'e2', at: Date.now(), role: 'tic', text: 'Now' },
    ] });
    await render();
    expect(textOf()).toContain('Yesterday');
    expect(textOf()).toContain('Today');
  });

  it('offers choices as big buttons, and sends the one that is picked', async () => {
    view = viewOf({ entries: [{ id: 'e1', at: Date.now(), role: 'tic', text: 'Which day?', choices: { options: ['Monday', 'Friday'], multi: false } }] });
    await render();
    expect(button('Monday')).toBeTruthy();
    expect(button('or type your own')).toBeTruthy();
    await act(async () => { button('Friday')!.click(); });
    expect(posts()[0]?.body).toEqual({ do: 'say', tic: 'tic_1', text: 'Friday', clientId: expect.stringMatching(/^pending-/) });
  });

  it('sends several ticked choices together', async () => {
    view = viewOf({ entries: [{ id: 'e1', at: Date.now(), role: 'tic', text: 'Which?', choices: { options: ['Bread', 'Milk', 'Eggs'], multi: true } }] });
    await render();
    expect(button('Send choices')!.disabled).toBe(true);
    await act(async () => { button('Bread')!.click(); });
    await act(async () => { button('Eggs')!.click(); });
    await act(async () => { button('Send choices')!.click(); });
    expect(posts()[0]?.body).toEqual({ do: 'say', tic: 'tic_1', text: 'Bread, Eggs', clientId: expect.stringMatching(/^pending-/) });
  });

  it('gets rid of choices once the person has answered', async () => {
    view = viewOf({ entries: [
      { id: 'e1', at: Date.now(), role: 'tic', text: 'Which?', choices: { options: ['Monday'], multi: false } },
      { id: 'e2', at: Date.now(), role: 'you', text: 'Monday' },
    ] });
    await render();
    expect(button('Monday')).toBeUndefined();
    expect(button('or type your own')).toBeUndefined();
  });

  it('opens past conversations read only', async () => {
    view = viewOf({ conversations: [{ id: 'c1', title: 'Power bill', at: Date.now(), count: 2 }] });
    history = { c1: [{ id: 'h1', at: Date.now(), role: 'you', text: 'Pay the bill' }] };
    await render();
    await act(async () => { button('History')!.click(); });
    expect(textOf()).toContain('Power bill');
    await act(async () => { container.querySelector('li button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await settle();
    expect(textOf()).toContain('Pay the bill');
    expect(textOf()).toContain('Read only.');
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('announces a finished reply once, for screen readers', async () => {
    view = viewOf({ entries: [{ id: 'e1', at: Date.now(), role: 'you', text: 'Hi' }] });
    await render();
    view = viewOf({ entries: [
      { id: 'e1', at: Date.now(), role: 'you', text: 'Hi' },
      { id: 'e2', at: Date.now(), role: 'tic', text: 'Hello back' },
    ] });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    const live = container.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe('Tic replied: Hello back');
  });
});
