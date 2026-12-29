// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The dialog is a native <dialog>, which the test browser does not open as a modal: a plain panel shows its contents instead.
vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, actions, children }: { title: string; actions?: React.ReactNode; children?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}>{children}{actions}</div>
  ),
}));
const passkey = vi.hoisted(() => ({ confirmWithPasskey: vi.fn(async (_request: string): Promise<string | null> => null) }));
vi.mock('../../connection', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../connection')>()), confirmWithPasskey: passkey.confirmWithPasskey }));

import { KeysPage } from '../KeysPage';
import { ModelsPage } from '../ModelsPage';
import { ToolsPage } from '../ToolsPage';
import { nextInWords } from '../SchedulesPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

/** A line that answers each settings request from a table, and records what was sent. */
function stubLine(answers: Record<string, unknown>) {
  const sent: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    sent.push({ url, body });
    const key = `${method} ${url.split('?')[0]}`;
    const answer = answers[key];
    if (answer === undefined) return new Response(JSON.stringify({ ok: false, code: 'failed', said: 'No answer.' }), { status: 409 });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  return sent;
}

async function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
  });
  // Lets the first read finish.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

/** Types into a controlled field the way a person does, so React sees the change. */
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const button = (scope: ParentNode, label: string) => Array.from(scope.querySelectorAll('button')).find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label) as HTMLButtonElement | undefined;

beforeEach(() => {
  passkey.confirmWithPasskey.mockReset();
  passkey.confirmWithPasskey.mockResolvedValue(null);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('API keys page', () => {
  it('sends nothing when the passkey is not confirmed, and says why', async () => {
    const sent = stubLine({ 'GET /api/phone/settings/keys': { model: [{ id: 'openai', state: 'none' }], search: [] } });
    passkey.confirmWithPasskey.mockResolvedValue('Cancelled. Nothing was approved.');
    const dom = await render(<KeysPage live onSaid={() => undefined} />);
    await act(async () => button(dom, 'Add the OpenAI key')!.click());
    await type(dom.ownerDocument.querySelector('input[type="password"]')!, 'sk-typed-key-0123456789');
    await act(async () => button(dom.ownerDocument.body, 'Save key')!.click());
    expect(passkey.confirmWithPasskey).toHaveBeenCalledWith('api-key');
    expect(sent.some((item) => item.body && 'key' in item.body)).toBe(false);
    expect(dom.ownerDocument.body.textContent).toContain('Cancelled. Nothing was approved.');
  });

  it('shows where each key comes from, never a key', async () => {
    stubLine({ 'GET /api/phone/settings/keys': { model: [{ id: 'openai', state: 'saved' }], search: [{ id: 'exa', state: 'env', saved: 0 }] } });
    const dom = await render(<KeysPage live onSaid={() => undefined} />);
    expect(dom.textContent).toContain('Saved on your Mac');
    expect(dom.textContent).toContain('Set on your Mac’s environment');
    expect(dom.querySelector('input[value]')).toBeNull();
  });
});

describe('models page', () => {
  it('shows the effort at once and takes it back, with a sentence, when the Mac does not save it', async () => {
    stubLine({ 'GET /api/phone/settings/models': { providers: [{ id: 'freerouter', state: 'env' }], models: ['fr-code'], defaults: { model: '', effort: 'off' } } });
    const dom = await render(<ModelsPage live onSaid={() => undefined} />);
    const radio = (name: string) => [...dom.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((item) => item.textContent?.trim() === name)!;
    expect(radio('Default').getAttribute('aria-checked')).toBe('true');
    await act(async () => radio('High').click());
    // The POST gets no answer from the stub, so the page must go back.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(radio('Default').getAttribute('aria-checked')).toBe('true');
    expect(dom.textContent).toContain('Not saved.');
  });
});

describe('schedules page', () => {
  it('says the next time in words before a schedule is saved', () => {
    const at = new Date(2026, 11, 27, 8, 0).getTime();
    expect(nextInWords({ kind: 'daily', time: '09:00' }, at)).toMatch(/^Next run: .*9:00/);
    expect(nextInWords({ kind: 'once', at: '2020-01-01T09:00' }, at)).toMatch(/already passed/);
  });
});

describe('tools page', () => {
  it('turns a plugin on only through the Mac: the switch goes back with the reason', async () => {
    stubLine({
      'POST /api/phone/settings/tools': { ok: false, code: 'at_mac', said: 'Approve a plugin on your Mac, where you can read what it runs.' },
      'GET /api/phone/settings/tools': {
        project: { id: 'abcdef0123456789', name: 'Demo', folder: '~/Demo' }, projects: [{ id: 'abcdef0123456789', name: 'Demo', folder: '~/Demo' }],
        servers: [], plugins: [{ name: 'notes', on: false, skills: 1, commands: 0, said: 'Off. Approve it on your Mac to use it.' }], pending: [],
      },
    });
    const dom = await render(<ToolsPage live onSaid={() => undefined} />);
    const toggle = dom.querySelector<HTMLInputElement>('input[role="switch"]')!;
    await act(async () => toggle.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(dom.querySelector<HTMLInputElement>('input[role="switch"]')!.checked).toBe(false);
    expect(dom.textContent).toContain('Not changed. Approve a plugin on your Mac');
  });

  it('checks each tool server from the phone', async () => {
    const sent = stubLine({
      'POST /api/phone/settings/tools': { ok: true, said: 'Checked each tool server.' },
      'GET /api/phone/settings/tools': {
        project: { id: 'abcdef0123456789', name: 'Demo', folder: '~/Demo' }, projects: [{ id: 'abcdef0123456789', name: 'Demo', folder: '~/Demo' }],
        servers: [{ name: 'notes', on: true, canToggle: true, said: 'Not checked yet' }], plugins: [], pending: [],
      },
    });
    const onSaid = vi.fn();
    const dom = await render(<ToolsPage live onSaid={onSaid} />);
    const check = dom.querySelector<HTMLButtonElement>('button[aria-label="Check"]')!;
    await act(async () => check.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(sent.some((item) => item.body?.do === 'check')).toBe(true);
    expect(onSaid).toHaveBeenCalledWith(expect.objectContaining({ ok: true, said: 'Checked each tool server.' }));
  });
});
