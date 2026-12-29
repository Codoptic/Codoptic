import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalPane } from '../project/TerminalPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// xterm needs a real layout engine; the pane's journey only needs it to exist and take writes.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    textarea = document.createElement('textarea');
    modes = { applicationCursorKeysMode: false };
    buffer = { active: { length: 0, viewportY: 0, getLine: () => undefined } };
    loadAddon() {}
    open(el: HTMLElement) {
      el.appendChild(this.textarea);
    }
    onData(listener: (data: string) => void) {
      mocks.onData = listener;
      return { dispose() {} };
    }
    write() {}
    reset() {}
    focus() {}
    dispose() {}
    getSelection() {
      return '';
    }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));

const mocks = vi.hoisted(() => ({ onData: null as null | ((data: string) => void) }));

class FakeEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private listeners = new Map<string, Array<(event: unknown) => void>>();
  constructor(readonly url: string) {
    sources.push(this);
  }
  addEventListener(name: string, listener: (event: unknown) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  /** Sends a named server event, as the Mac's stream would. */
  emit(name: string, data: unknown) {
    for (const listener of this.listeners.get(name) ?? []) listener({ data: JSON.stringify(data), lastEventId: '0' });
  }
  close() {
    this.readyState = 2;
  }
}
const sources: FakeEventSource[] = [];

interface Call { url: string; method: string; body: Record<string, unknown> | null }
let calls: Call[] = [];
let listing: Array<{ id: string; started: number; lastLine: string; inputSeq: number }> = [];
let inputOutcome: number = 200;
let terminalId = '';

beforeEach(() => {
  calls = [];
  sources.length = 0;
  // A new id per test: typing is kept per terminal for the life of the page, so one id would carry numbers over.
  terminalId = globalThis.crypto.randomUUID();
  listing = [{ id: terminalId, started: 1, lastLine: 'user@mac project %', inputSeq: 0 }];
  inputOutcome = 200;
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url, method, body });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('/api/phone/terminal?project=')) return json({ terminals: listing });
    if (url === '/api/phone/terminal' && method === 'POST') {
      const made = { id: globalThis.crypto.randomUUID(), started: 2, lastLine: '', inputSeq: 0 };
      listing = [...listing, made];
      return json({ ok: true, said: 'Opened a terminal in Demo.', terminal: made });
    }
    if (url.endsWith('/close')) {
      listing = listing.filter((item) => !url.includes(item.id));
      return json({ ok: true, said: 'Closed the terminal.' });
    }
    if (url.endsWith('/input')) return inputOutcome === 200 ? json({ ok: true, seq: body?.seq }) : json({ error: { message: 'Gone.' } }, inputOutcome);
    if (url.endsWith('/resize')) return json({ ok: true });
    return new Response('', { status: 404 });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function render(live = true) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(<TerminalPane project={{ id: 'demo', name: 'Demo' }} live={live} onSaid={vi.fn()} />));
  // Loaded on demand, which takes longer on a busy machine.
  await vi.waitFor(async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(host.querySelector('[role="tab"], [role="alert"]')).not.toBeNull();
    // The screen's own library loads after the tabs show, and only then does the terminal open its line and take keys.
    if (live && host.querySelector('[role="tab"]')) expect(sources.length).toBeGreaterThan(0);
  }, { timeout: 10_000 });
  return { host, root };
}
const button = (host: HTMLElement, label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const tab = (host: HTMLElement, name: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((node) => node.textContent === name)!;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));

describe('the terminal pane', () => {
  it('lists the project’s terminals', async () => {
    const { host, root } = await render();
    expect(tab(host, 'Terminal 1').getAttribute('aria-selected')).toBe('true');
    await act(async () => root.unmount());
  });

  it('New opens another shell in the project and selects it', async () => {
    const { host, root } = await render();
    await act(async () => button(host, 'New terminal').click());
    await settle();
    const opened = calls.find((call) => call.method === 'POST' && call.url === '/api/phone/terminal');
    expect(opened?.body).toMatchObject({ project: 'demo' });
    expect(typeof opened?.body?.requestId).toBe('string');
    expect(tab(host, 'Terminal 2').getAttribute('aria-selected')).toBe('true');
    await act(async () => root.unmount());
  });

  it('asks before closing, and does nothing when the person keeps the terminal', async () => {
    const { host, root } = await render();
    await act(async () => button(host, 'Close this terminal').click());
    expect(document.querySelector('dialog')?.textContent).toContain('Close this terminal?');
    await act(async () => [...document.querySelectorAll('button')].find((node) => node.textContent === 'Keep it')!.click());
    expect(calls.some((call) => call.url.endsWith('/close'))).toBe(false);
    await act(async () => root.unmount());
  });

  it('sends a key once, in order, with the next number', async () => {
    const { host, root } = await render();
    // Arrows send on press, so they repeat while held; a tap is a press.
    await act(async () => button(host, 'Up arrow').dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await act(async () => button(host, 'Up arrow').dispatchEvent(new Event('pointerup', { bubbles: true })));
    await settle();
    const sent = calls.filter((call) => call.url.endsWith('/input'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ data: '\u001b[A', seq: 1 });
    await act(async () => root.unmount());
  });

  it('keeps typing while the line is down, shows it as waiting, and sends it when back', async () => {
    const { host, root } = await render();
    inputOutcome = 500;
    await act(async () => button(host, 'Pipe').click());
    await settle();
    expect(host.textContent).toContain('Waiting for the line');
    inputOutcome = 200;
    await act(async () => new Promise((resolve) => setTimeout(resolve, 900)));
    await settle();
    expect(calls.filter((call) => call.url.endsWith('/input')).at(-1)?.body).toEqual({ data: '|', seq: 1 });
    await act(async () => root.unmount());
  });

  it('shows the exit code, and Start again opens a new shell in its place', async () => {
    const { host, root } = await render();
    const stream = sources[sources.length - 1]!;
    expect(stream.url).toBe(`/api/phone/terminal/${terminalId}/stream`);
    await act(async () => stream.emit('exit', { code: 3 }));
    expect(host.textContent).toContain('The shell ended with code 3.');
    await act(async () => [...host.querySelectorAll('button')].find((node) => node.textContent === 'Start again')!.click());
    await settle();
    expect(calls.some((call) => call.url.endsWith('/close'))).toBe(true);
    expect(calls.filter((call) => call.method === 'POST' && call.url === '/api/phone/terminal')).toHaveLength(1);
    expect(host.textContent).not.toContain('The shell ended');
    await act(async () => root.unmount());
  });

  it('a refused list says so and can be tried again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Your Mac did not answer.' } }), { status: 500 })));
    const { host, root } = await render();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Your Mac did not answer.');
    expect(host.querySelector('button[aria-label="New terminal"]')).not.toBeNull();
    await act(async () => root.unmount());
  });
});
