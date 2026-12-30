// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The dialog is a native <dialog>, which the test browser does not open as a modal: a plain panel shows its contents instead.
vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));

import { TicScreen } from '../TicScreen';
import { addWords, whenOf } from '../labels';
import { timingFrom } from '../RoutinesPanel';
import { FAST_MS, SLOW_MS } from '../useTic';
import { typeInBox, wordsIn } from '@/components/composer/__tests__/box';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tic = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 };
const other = { id: 'tic_2', name: 'Work', colour: 'teal', about: '', createdAt: 2 };
const quiet = { briefAt: null, checkin: null, quiet: { from: '21:00', to: '07:00' }, watches: [] };

function viewOf(over: Record<string, unknown> = {}) {
  return { tics: [tic], tic, entries: [], approvals: [], tasks: [], memory: [], rules: [], routines: [], history: [], settings: quiet, busy: false, ...over };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let view: ReturnType<typeof viewOf>;
let reply: Record<string, unknown>;
let container: HTMLDivElement;
let root: Root;

function respond(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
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
/** A row of the open More menu, which is drawn over the page. */
const menuRow = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('[role^=menuitem]')).find((item) => item.textContent?.trim().startsWith(label));
const textOf = () => container.textContent ?? '';
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => {
  calls = [];
  view = viewOf();
  reply = { ok: true };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => respond(url, init)));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Tic screen: conversation and approvals', () => {
  it('names the Tic, says what to try when empty, and keeps the trust line', async () => {
    await render();
    expect(textOf()).toContain('Tic can remind you, keep a list');
    expect(textOf()).toContain('Private mail and messages are read only on this Mac.');
    expect(button('Remind me to pay the power bill on Friday.')).toBeTruthy();
    expect(container.querySelector('[aria-label="Tic"]')).toBeTruthy();
  });

  it('shows the exact preview and why, with a named approve and Decline, and no Always when it cannot be remembered', async () => {
    view = viewOf({ approvals: [{ id: 'ap_1', tool: 'mail.send', kind: 'send', preview: 'Send to Sam: "See you at 10"', why: 'You asked me to reply.', canRemember: false, status: 'waiting' }] });
    await render();
    const card = container.querySelector('[role="group"][aria-labelledby]') as HTMLElement;
    // The group is named by its preview, so a screen reader says what is being approved.
    expect(card.getAttribute('aria-labelledby')).toBeTruthy();
    expect(document.getElementById(card.getAttribute('aria-labelledby')!)?.textContent).toBe('Send to Sam: "See you at 10"');
    expect(card.textContent).toContain('Send to Sam: "See you at 10"');
    expect(card.textContent).toContain('You asked me to reply.');
    expect(button('Yes, send it')).toBeTruthy();
    expect(button('Decline')).toBeTruthy();
    expect(button('Always for this')).toBeUndefined();
  });

  it('offers Always for this only when the approval can be remembered', async () => {
    view = viewOf({ approvals: [{ id: 'ap_2', tool: 'calendar.add', kind: 'write', preview: 'Add: Dentist, 9 am', why: 'You asked.', canRemember: true, status: 'waiting' }] });
    await render();
    expect(button('Always for this')).toBeTruthy();
  });

  it('posts the answer with the approval id when the approve button is pressed', async () => {
    view = viewOf({ approvals: [{ id: 'ap_1', tool: 'x', kind: 'send', preview: 'p', why: 'w', canRemember: false, status: 'waiting' }] });
    await render();
    await act(async () => { button('Yes, send it')!.click(); });
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.url).toBe('/api/tic?tic=tic_1');
    expect(post?.body).toEqual({ do: 'answer', tic: 'tic_1', approval: 'ap_1', yes: true });
  });

  it('sends typed words with say, and clears the box', async () => {
    await render();
    const box = container.querySelector('[data-testid="tic-editor"]') as HTMLElement;
    await act(async () => { typeInBox(box, 'Remind me at 5'); });
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.body).toEqual({ do: 'say', tic: 'tic_1', text: 'Remind me at 5', clientId: expect.stringMatching(/^pending-/) });
    expect(wordsIn(container.querySelector('[data-testid="tic-editor"]') as HTMLElement)).toBe('');
  });

  it('keeps the words and says why when Tic does not take them', async () => {
    reply = { ok: false, error: 'Tic is busy with another message.' };
    await render();
    const box = container.querySelector('[data-testid="tic-editor"]') as HTMLElement;
    await act(async () => { typeInBox(box, 'Hello'); });
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Tic is busy with another message.');
    expect(wordsIn(container.querySelector('[data-testid="tic-editor"]') as HTMLElement)).toBe('Hello');
  });

  it('shows Stop while busy and posts stop when pressed', async () => {
    view = viewOf({ busy: true });
    await render();
    expect(button('Stop Tic')).toBeTruthy();
    await act(async () => { button('Stop Tic')!.click(); });
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ do: 'stop', tic: 'tic_1' });
  });

  it('hides Stop when idle', async () => {
    await render();
    expect(button('Stop Tic')).toBeUndefined();
  });
});

describe('Tic screen: reading and polling', () => {
  it('looks again every 2 seconds while busy, and every 15 seconds otherwise', async () => {
    vi.useFakeTimers();
    view = viewOf({ busy: true });
    await render();
    // The live stream is a GET too, but it is not a read of the view.
    const reads = () => calls.filter((call) => call.method === 'GET' && !call.url.includes('stream=1')).length;
    expect(reads()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(FAST_MS); });
    expect(reads()).toBe(2);

    view = viewOf({ busy: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(FAST_MS + 1_000); });
    const before = reads();
    await act(async () => { await vi.advanceTimersByTimeAsync(SLOW_MS); });
    expect(reads()).toBeGreaterThan(before);
  });

  it('switches between Tics when there are several', async () => {
    view = viewOf({ tics: [tic, other] });
    await render();
    const switcher = container.querySelector('button[aria-label="Tic. Switch Tic"]');
    expect(switcher).toBeTruthy();
  });

  it('offers no switcher when there is one Tic', async () => {
    await render();
    expect(container.querySelector('button[aria-label="Tic. Switch Tic"]')).toBeNull();
  });
});

describe('Tic screen: places', () => {
  it('ticks a task done, and only that', async () => {
    view = viewOf({ tasks: [{ id: 't1', title: 'Book the car service', status: 'open', createdAt: 1, updatedAt: 1 }] });
    await render();
    await act(async () => { button('Tic menu')!.click(); });
    await act(async () => { menuRow('Tasks')!.click(); });
    const box = container.querySelector('ul[aria-label="Tasks"] input[type="checkbox"]') as HTMLInputElement;
    expect(box).toBeTruthy();
    await act(async () => { box.click(); });
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ do: 'task.done', tic: 'tic_1', id: 't1', done: true });
  });

  it('shows what to try in an empty Routines list', async () => {
    await render();
    await act(async () => { button('Tic menu')!.click(); });
    await act(async () => { menuRow('Routines')!.click(); });
    expect(textOf()).toContain('Nothing runs by itself yet.');
  });

  it('forgets a memory only after a second press', async () => {
    view = viewOf({ memory: [{ id: 'm1', text: 'Likes the 7 am train', at: 1, origin: 'you' }] });
    await render();
    await act(async () => { button('Tic menu')!.click(); });
    await act(async () => { menuRow('Memory')!.click(); });
    await act(async () => { button('Forget: Likes the 7 am train')!.click(); });
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    await act(async () => { button('Forget')!.click(); });
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ do: 'memory.forget', tic: 'tic_1', id: 'm1' });
  });
});

describe('Tic helpers', () => {
  it('turns the routine form into a timing, or says what is missing', () => {
    expect(timingFrom('daily', '08:00', 1, 4, '')).toEqual({ kind: 'daily', time: '08:00' });
    expect(timingFrom('weekly', '09:30', 2, 4, '')).toEqual({ kind: 'weekly', day: 2, time: '09:30' });
    expect(timingFrom('every', '', 1, 3, '')).toEqual({ kind: 'every', minutes: 180 });
    expect(timingFrom('every', '', 1, 0, '')).toEqual(expect.any(String));
    expect(timingFrom('once', '', 1, 4, '2027-03-01T09:00')).toEqual({ kind: 'once', at: '2027-03-01T09:00' });
    expect(timingFrom('daily', '8am', 1, 4, '')).toEqual(expect.any(String));
  });

  it('adds dictated words after what is typed', () => {
    expect(addWords('', 'hello')).toBe('hello');
    expect(addWords('Remind me ', 'at five')).toBe('Remind me at five');
  });

  it('says today, a weekday, or a date', () => {
    const now = new Date(2026, 11, 28, 12, 0).getTime();
    expect(whenOf(new Date(2026, 11, 28, 9, 5).getTime(), now)).toMatch(/^Today /);
    expect(whenOf(new Date(2026, 11, 30, 9, 5).getTime(), now)).toMatch(/^Wed /);
    expect(whenOf(new Date(2027, 0, 20, 9, 5).getTime(), now)).toMatch(/Jan/);
  });
});

describe('Tic screen: a link to one Tic’s chat', () => {
  afterEach(() => window.history.replaceState({}, '', '/'));

  it('opens the Tic named in ?tic= when it is one of the person’s', async () => {
    view = viewOf({ tics: [tic, other], tic: other });
    window.history.replaceState({}, '', '/tic?tic=tic_2');
    await render();
    await flush();
    expect(calls.some((call) => call.method === 'GET' && call.url.includes('tic=tic_2'))).toBe(true);
  });

  it('ignores a ?tic= that is not a plain Tic id, and opens the default Tic', async () => {
    window.history.replaceState({}, '', '/tic?tic=../../etc');
    await render();
    await flush();
    expect(calls.some((call) => call.url.includes('tic=')) ).toBe(false);
    expect(textOf()).toContain('Tic');
  });

  it('asks for an unknown but well-formed Tic id without breaking the screen', async () => {
    window.history.replaceState({}, '', '/tic?tic=tic_gone');
    await render();
    await flush();
    expect(calls.some((call) => call.method === 'GET' && call.url.includes('tic=tic_gone'))).toBe(true);
    // The page says so once, and shows the first Tic rather than an empty screen.
    expect(textOf()).toContain('That Tic is no longer here. Showing your first Tic.');
  });
});
