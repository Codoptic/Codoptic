// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, actions, children }: { title: string; actions?: React.ReactNode; children?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}>{children}{actions}</div>
  ),
}));

import { KeysPage } from '../KeysPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const KEYS = { model: [{ id: 'openai', state: 'saved' }, { id: 'anthropic', state: 'none' }], search: [{ id: 'exa', state: 'added', saved: 1 }] };

/** A line that answers the keys page and the key check from a table, and records every request. */
function stubLine(check: unknown, checkStatus = 200) {
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    sent.push(`${method} ${url}`);
    if (method === 'GET') return new Response(JSON.stringify(KEYS), { status: 200 });
    return new Response(JSON.stringify(check), { status: checkStatus });
  }));
  return sent;
}

async function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(element));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  return container;
}

const button = (scope: ParentNode, label: string) => Array.from(scope.querySelectorAll('button')).find((item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label) as HTMLButtonElement | undefined;

beforeEach(() => undefined);
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('the phone’s Test for each saved key', () => {
  it('shows a Test button for every key that is set, and none for a key that is not', async () => {
    stubLine({});
    const page = await render(<KeysPage live onSaid={() => undefined} />);
    expect(button(page, 'Test the OpenAI key')).toBeDefined();
    expect(button(page, 'Test the Exa key')).toBeDefined();
    expect(button(page, 'Test the Anthropic key')).toBeUndefined();
  });

  it('asks the Mac to check the key, then says it works, and never shows the key', async () => {
    const sent = stubLine({ ok: true, said: 'Works. The key was accepted.' });
    const page = await render(<KeysPage live onSaid={() => undefined} />);
    await act(async () => button(page, 'Test the OpenAI key')!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(sent).toContain('POST /api/phone/settings/keys/check');
    expect(page.textContent).toContain('Works. The key was accepted.');
    expect(page.querySelector('input[type="password"]')).toBeNull();
  });

  it('shows the plain reason when the check fails, and the Test button stays usable', async () => {
    stubLine({ ok: false, code: 'not_possible', said: 'The provider refused the key.' }, 409);
    const page = await render(<KeysPage live onSaid={() => undefined} />);
    await act(async () => button(page, 'Test the OpenAI key')!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const alert = page.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('The provider refused the key.');
    expect(button(page, 'Test the OpenAI key')!.disabled).toBe(false);
  });
});
