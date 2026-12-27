// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The dialog is a native <dialog>, which the test browser does not open as a modal: a plain panel shows its contents instead.
vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => <div role="dialog" aria-label={title}>{children}</div>,
}));
const passkey = vi.hoisted(() => ({ confirmWithPasskey: vi.fn(async (_request: string): Promise<string | null> => null) }));
vi.mock('../connection', async (importOriginal) => ({ ...(await importOriginal<typeof import('../connection')>()), confirmWithPasskey: passkey.confirmWithPasskey }));

import { NewSession } from '../NewSession';
import { AgentsPage } from '../settings/AgentsPage';
import { BudgetsPage } from '../settings/BudgetsPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shop = { id: 'p1', name: 'shop', folder: '~/Work' };
const agents = [
  { id: 'claude-code', name: 'Claude Code', installed: true, signedIn: false, models: [], problem: 'Sign in on your Mac.' },
  { id: 'codex', name: 'Codex', installed: true, signedIn: true, models: [{ id: 'gpt-5', name: 'GPT-5' }] },
  { id: 'antigravity', name: 'Antigravity', installed: false, signedIn: null, models: [] },
  { id: 'opencode', name: 'OpenCode', installed: true, signedIn: true, models: [] },
];

type Asked = { url: string; method: string; body: Record<string, unknown> | null };
let asked: Asked[] = [];
let answerFor: (url: string, method: string) => unknown = () => ({});

function stubLine() {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    asked.push({ url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    return new Response(JSON.stringify(answerFor(url, method)), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
let root: Root | null = null;
let host: HTMLDivElement | null = null;
async function render(element: React.ReactElement) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root?.render(element); });
  await settle();
}
const buttonWith = (text: string) => Array.from(host?.querySelectorAll('button') ?? []).find((item) => item.textContent?.includes(text) || item.getAttribute('aria-label')?.includes(text)) as HTMLButtonElement | undefined;
const press = async (element: HTMLElement | undefined) => { await act(async () => { element?.click(); }); await settle(); };

beforeEach(() => {
  asked = [];
  passkey.confirmWithPasskey.mockReset();
  passkey.confirmWithPasskey.mockResolvedValue(null);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

describe('choosing another agent for a new session on the phone', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; };
    answerFor = (url, method) => {
      if (url.startsWith('/api/phone/projects')) return { projects: [shop] };
      if (url.startsWith('/api/phone/branches')) return { branches: [] };
      if (url === '/api/phone/agents') return { agents };
      if (url === '/api/phone/start' && method === 'POST') return { ok: true, said: 'Started.', runId: 'run-1' };
      return {};
    };
    stubLine();
  });

  const show = () => render(<NewSession live full={false} line="live" heardAt={null} onRetry={() => {}} onBack={() => {}} onStarted={() => {}} onSaid={() => {}} />);
  const sent = () => asked.find((item) => item.url === '/api/phone/start')?.body;

  it('lists an agent that is not installed or not signed in, and does not let it be chosen', async () => {
    await show();
    await press(buttonWith('Agent: Codoptic'));
    const claude = buttonWith('Claude Code');
    const antigravity = buttonWith('Antigravity');
    expect(claude?.disabled).toBe(true);
    expect(claude?.textContent).toContain('Sign in on the Mac');
    expect(antigravity?.disabled).toBe(true);
    expect(antigravity?.textContent).toContain('Sign in on the Mac');
    expect(buttonWith('Codex')?.disabled).toBe(false);
  });

  it('sends the chosen agent with its own model choice, and no Codoptic model or thinking', async () => {
    await show();
    await press(buttonWith('Agent: Codoptic'));
    await press(buttonWith('Codex'));
    expect(buttonWith('Agent: Codex')).toBeTruthy();
    expect(buttonWith('Model: Default')).toBeTruthy();
    const box = host!.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Fix the cart');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { box.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    expect(sent()).toEqual({ requestId: expect.any(String), project: 'p1', prompt: 'Fix the cart', mode: 'code', agent: { id: 'codex' } });
  });
});

describe('the agents in Settings', () => {
  it('shows each allowance window as a meter with its reset time, and asks again on request', async () => {
    const resetsAt = Date.now() + 3 * 3600_000;
    answerFor = (url) => (url.startsWith('/api/phone/agents') ? { agents: [{ ...agents[1], allowance: { plan: 'Pro', readAt: Date.now(), windows: [{ name: '5 hours', usedPercent: 40, resetsAt }] } }] } : {});
    stubLine();
    await render(<AgentsPage live onSaid={() => {}} />);
    const meter = host!.querySelector('[role="meter"][aria-label="Codex 5 hours"]');
    expect(meter?.getAttribute('aria-valuenow')).toBe('40');
    expect(host!.textContent).toContain('40% used');
    expect(host!.textContent).toContain('Starts again');
    await press(buttonWith('Ask again'));
    expect(asked.some((item) => item.url === '/api/phone/agents?again=1')).toBe(true);
  });
});

describe('the token budgets on the phone', () => {
  const settings = { on: false, standard: {}, models: {}, agents: {} };
  beforeEach(() => {
    answerFor = (url, method) => (url.startsWith('/api/phone/analytics/budgets') && method === 'GET' ? { settings, prices: {}, uses: [] } : method === 'POST' ? { settings: { ...settings, on: true, standard: { day: 5e9, week: 10e9, month: 100e9 } }, prices: {}, uses: [] } : {});
    stubLine();
  });

  it('is off by default, and saving asks for the passkey and sends the limits with it', async () => {
    await render(<BudgetsPage live onSaid={() => {}} />);
    const toggle = host!.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(toggle.checked).toBe(false);
    await act(async () => { toggle.click(); });
    await settle();
    expect(host!.querySelector<HTMLInputElement>('input[placeholder="No limit"]')).toBeTruthy();
    expect((host!.querySelectorAll<HTMLInputElement>('input[placeholder="No limit"]'))[0]!.value).toBe('5B');
    await press(buttonWith('Save limits'));
    expect(passkey.confirmWithPasskey).toHaveBeenCalledWith('budget-limits');
    const post = asked.find((item) => item.method === 'POST');
    expect(post?.url).toBe('/api/phone/analytics/budgets');
    expect(post?.body).toMatchObject({ toolCallId: 'budget-limits', settings: { on: true, standard: { day: 5e9, week: 10e9, month: 100e9 } } });
  });

  it('does not save when the passkey is not confirmed', async () => {
    passkey.confirmWithPasskey.mockResolvedValue('Cancelled. Nothing was approved.');
    await render(<BudgetsPage live onSaid={() => {}} />);
    await act(async () => { host!.querySelector<HTMLInputElement>('input[role="switch"]')!.click(); });
    await settle();
    await press(buttonWith('Save limits'));
    expect(asked.some((item) => item.method === 'POST')).toBe(false);
    expect(host!.textContent).toContain('Cancelled. Nothing was approved.');
  });
});
