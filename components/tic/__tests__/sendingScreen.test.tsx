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
import { readDraft, writeSending } from '../drafts';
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


describe('a sent message until the server holds it', () => {
  it('shows a message still on its way after a reload, and does not send it again', async () => {
    writeSending('tic_1', [{ id: 'pending-1-aaaaaa', text: 'book the table', at: Date.now() }]);
    await render();
    expect(textOf()).toContain('book the table');
    expect(textOf()).toContain('Sending');
    expect(posts()).toHaveLength(0);
  });

  it('lets go of the sending bubble only when the saved thread holds the message', async () => {
    writeSending('tic_1', [{ id: 'pending-1-aaaaaa', text: 'book the table', at: Date.now() }]);
    view = viewOf({ entries: [{ id: 'e1', at: Date.now(), role: 'you', text: 'book the table', clientId: 'pending-1-aaaaaa' }] });
    await render();
    await settle();
    expect(textOf()).not.toContain('Sending');
    expect(readStored()).toEqual([]);
  });

  it('puts a message the server never took back in the box, as not sent, and does not send it', async () => {
    writeSending('tic_1', [{ id: 'pending-1-aaaaaa', text: 'book the table', at: Date.now() - 120_000 }]);
    await render();
    await settle();
    expect(textOf()).toContain('It did not reach Tic before the page was reloaded.');
    expect(wordsIn(box())).toBe('book the table');
    expect(posts()).toHaveLength(0);
  });
});

describe('a Tic that is no longer here', () => {
  it('falls back to the first Tic and says so, instead of showing the wrong screen', async () => {
    window.history.replaceState(null, '', '/?tic=tic_gone');
    await render({ endpoint: '/api/tic' });
    await settle();
    expect(textOf()).toContain('That Tic is no longer here. Showing your first Tic.');
    expect(window.location.search).not.toContain('tic=');
    window.history.replaceState(null, '', '/');
  });
});

function readStored(): unknown[] {
  return JSON.parse(window.localStorage.getItem('tic-sending:tic_1') ?? '[]') as unknown[];
}

describe('an approval to several people', () => {
  it('sends only the people left ticked', async () => {
    const people = ['sam@example.com', 'kim@example.com', 'lee@example.com'];
    view = viewOf({ approvals: [{ id: 'ap_1', tool: 'gmail_send', kind: 'send', preview: 'Send an email', why: 'You asked', canRemember: false, status: 'waiting', picks: people }] });
    await render();
    const kim = Array.from(container.querySelectorAll('label')).find((label) => label.textContent?.includes('kim@example.com'))!.querySelector('input') as HTMLInputElement;
    await act(async () => { kim.click(); });
    const approve = Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === 'Yes, send it') as HTMLButtonElement;
    expect(approve).toBeTruthy();
    await act(async () => { approve.click(); });
    const answer = posts().find((call) => call.body?.do === 'answer');
    expect(answer?.body).toMatchObject({ approval: 'ap_1', yes: true, only: ['sam@example.com', 'lee@example.com'] });
  });
});
