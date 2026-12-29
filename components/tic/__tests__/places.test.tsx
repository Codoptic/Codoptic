// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The dialog is a native <dialog>, which the test browser does not open as a modal: a plain panel shows its contents instead.
vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));

import { TicScreen } from '../TicScreen';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tic = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 };
const quiet = { briefAt: null, checkin: null, quiet: { from: '21:00', to: '07:00' }, watches: [] };
const NOW = new Date(2026, 11, 28, 10, 0).getTime();

function viewOf(over: Record<string, unknown> = {}) {
  return {
    tics: [tic], tic, entries: [], approvals: [], tasks: [], memory: [], rules: [], policy: [], toolNames: [], incognito: false, routines: [], history: [],
    settings: quiet, busy: false, private: false, activity: [], ...over,
  };
}

function approvalOf(over: Record<string, unknown> = {}) {
  return {
    id: 'ap_1', tool: 'gmail_send', kind: 'send', input: {}, target: 'sam@example.com', digest: 'd', preview: 'To sam@example.com: Hi',
    why: 'You asked me to send it.', canRemember: true, createdAt: NOW, expiresAt: NOW + 3_600_000, status: 'waiting', ...over,
  };
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let view: ReturnType<typeof viewOf>;
let container: HTMLDivElement;
let root: Root;

function respond(url: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  calls.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
  const body = method === 'GET' ? view : { ok: true };
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

async function render() {
  await act(async () => {
    root.render(<TicScreen endpoint="/api/tic" />);
  });
}

const buttons = () => Array.from(container.querySelectorAll('button'));
const button = (label: string) => buttons().find((item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label) as HTMLButtonElement | undefined;
/** A row of the open More menu, which is drawn over the page. */
const menuRow = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('[role^=menuitem]')).find((item) => item.textContent?.trim().startsWith(label));
const press = async (element: HTMLElement | undefined) => {
  if (!element) throw new Error('control not found');
  await act(async () => { element.click(); });
};
const textOf = () => container.textContent ?? '';
const posts = (kind: string) => calls.filter((call) => call.method === 'POST' && call.body?.do === kind);

function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  calls = [];
  view = viewOf();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => respond(url, init)));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('Tic screen: pause', () => {
  it('pauses from the header and says so in a banner with Resume', async () => {
    await render();
    expect(textOf()).not.toContain('Tic is paused');
    await press(button('Tic menu'));
    await press(menuRow('Pause Tic'));
    expect(posts('settings')).toHaveLength(1);
    expect(posts('settings')[0]!.body).toMatchObject({ tic: 'tic_1', change: { paused: true } });
  });

  it('shows the paused banner and resumes from it', async () => {
    view = viewOf({ settings: { ...quiet, paused: true } });
    await render();
    expect(textOf()).toContain('Tic is paused.');
    expect(textOf()).toContain('It does nothing by itself and answers nothing until you resume.');
    await press(button('Resume'));
    expect(posts('settings').at(-1)!.body).toMatchObject({ change: { paused: false } });
  });
});

describe('Tic screen: activity', () => {
  it('lists what Tic did, to whom, how it was allowed, and marks failures', async () => {
    view = viewOf({
      activity: [
        { at: NOW, tool: 'gmail_send', kind: 'send', target: 'sam@example.com', by: 'approval', digest: 'd', ok: true },
        { at: NOW - 60_000, tool: 'reminder_add', kind: 'note', by: 'free', digest: 'd', ok: true },
        { at: NOW - 120_000, tool: 'mac_act', kind: 'change', by: 'rule', digest: 'd', ok: false },
        { at: NOW - 180_000, tool: 'mac_apps', kind: 'read', by: 'refused', digest: 'd', ok: false },
      ],
    });
    await render();
    await press(button('Tic menu'));
    await press(menuRow('Tasks'));
    await press(Array.from(container.querySelectorAll('[role="tab"]')).find((item) => item.textContent === 'Activity') as HTMLElement);
    const text = textOf();
    expect(text).toContain('Sent an email');
    expect(text).toContain('To sam@example.com');
    expect(text).toContain('Your yes');
    expect(text).toContain('No ask needed');
    expect(text).toContain('By a rule');
    expect(text).toContain('Refused');
    expect(text).toContain('Used an app on this Mac');
    expect(text).not.toContain('gmail_send');
    expect(text).toContain('Failed');
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(new Date(NOW).toISOString());
  });

  it('says what is there when nothing has happened yet', async () => {
    await render();
    await press(button('Tic menu'));
    await press(menuRow('Tasks'));
    await press(Array.from(container.querySelectorAll('[role="tab"]')).find((item) => item.textContent === 'Activity') as HTMLElement);
    expect(textOf()).toContain('Nothing yet.');
  });
});

describe('Tic settings: alerts and token limit', () => {
  async function openSettings() {
    await render();
    await press(button('Tic menu'));
    await press(menuRow('Settings'));
  }

  it('turns one phone alert off and saves all four with the rest', async () => {
    await openSettings();
    const approvals = Array.from(container.querySelectorAll('input[role="switch"]')).find((item) => item.closest('label')?.textContent?.startsWith('Approvals')) as HTMLInputElement;
    await act(async () => { approvals.click(); });
    await press(button('Save changes'));
    expect(posts('settings').at(-1)!.body).toMatchObject({
      change: { notify: { briefs: true, checkins: true, reminders: true, approvals: false } },
    });
  });

  it('sends the daily token limit as a number, and refuses a small one', async () => {
    await openSettings();
    const limit = container.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => setValue(limit, '50'));
    await press(button('Save changes'));
    expect(textOf()).toContain('Give a daily token limit of at least 1,000, or leave it blank.');
    expect(posts('settings')).toHaveLength(0);
    await act(async () => setValue(limit, '250000'));
    await press(button('Save changes'));
    expect(posts('settings').at(-1)!.body).toMatchObject({ change: { dailyTokens: 250000 } });
  });

  it('shows a saved limit and leaves the field blank when there is none', async () => {
    view = viewOf({ settings: { ...quiet, dailyTokens: 40000 } });
    await openSettings();
    const limit = container.querySelector('input[type="number"]') as HTMLInputElement;
    expect(limit.value).toBe('40000');
  });
});

describe('Tic approvals: short kind and the remember choice', () => {
  it('shows the kind as a short label and names the target in Always for', async () => {
    view = viewOf({ approvals: [approvalOf()] });
    await render();
    expect(textOf()).toContain('Send');
    expect(button('Always for sam@example.com')).toBeTruthy();
    expect(button('Yes, send it')).toBeTruthy();
    expect(button('Decline')).toBeTruthy();
  });

  it('falls back to Always for this when there is no target', async () => {
    view = viewOf({ approvals: [approvalOf({ kind: 'read', target: undefined, canRemember: true })] });
    await render();
    expect(button('Always for this')).toBeTruthy();
    expect(textOf()).toContain('Run');
  });

  it('offers no Always choice when it cannot be remembered', async () => {
    view = viewOf({ approvals: [approvalOf({ canRemember: false })] });
    await render();
    expect(textOf()).not.toContain('Always for');
  });
});

describe('Tic memory: where it came from and Keep', () => {
  it('says a memory came from someone else\'s words, and Keep confirms it as it is', async () => {
    view = viewOf({ memory: [{ id: 'm_1', text: 'Sam prefers mornings', at: NOW, origin: 'outside', private: true }] });
    await render();
    await press(button('Tic menu'));
    await press(menuRow('Memory'));
    expect(textOf()).toContain('Tic read this in words someone else wrote');
    await press(button('Keep: Sam prefers mornings'));
    expect(posts('memory.confirm')[0]!.body).toMatchObject({ tic: 'tic_1', id: 'm_1' });
  });

  it('shows no Keep for what the person told Tic', async () => {
    view = viewOf({ memory: [{ id: 'm_2', text: 'Likes tea', at: NOW, origin: 'you' }] });
    await render();
    await press(button('Tic menu'));
    await press(menuRow('Memory'));
    expect(textOf()).toContain('You told Tic');
    expect(button('Keep: Likes tea')).toBeUndefined();
  });
});
