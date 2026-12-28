// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AlertSettingsSchema } from '@/lib/alerts/settings';

const passkey = vi.hoisted(() => ({ confirmWithPasskey: vi.fn(async (_request: string): Promise<string | null> => null) }));
vi.mock('../../connection', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../connection')>()), confirmWithPasskey: passkey.confirmWithPasskey }));

import { AlertsPage } from '../AlertsPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement;
/** What the Mac has stored, and what it answers to each save, in order. */
let stored = 'old@x.test';
let answers: Array<{ status: number; body: unknown; stores?: string }> = [];

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(async () => {
  stored = 'old@x.test';
  answers = [];
  passkey.confirmWithPasskey.mockReset();
  passkey.confirmWithPasskey.mockResolvedValue(null);
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const answer = answers.shift()!;
      if (answer.stores !== undefined) stored = answer.stores;
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }
    return new Response(JSON.stringify({ settings: AlertSettingsSchema.parse({ email: { enabled: true, to: stored } }), has: { smtpPassword: false, ntfyToken: false }, canSendEmail: true, problem: null }), { status: 200 });
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root?.render(<AlertsPage live onSaid={() => undefined} />));
  await settle();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const box = () => container.querySelector<HTMLInputElement>('input[inputmode="email"]')!;
const saveButton = () => Array.from(container.querySelectorAll('button')).find((item) => item.textContent === 'Save addresses')!;
async function typeAndSave(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), value);
    box().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => saveButton().click());
  await settle();
}

it('keeps the typed list when the Mac refuses a typo', async () => {
  answers = [{ status: 400, body: { ok: false, code: 'bad_request', said: 'Check the alert settings and try again.' } }];
  await typeAndSave('a@x.test, b@x.test, typo@');
  expect(container.textContent).toContain('Not saved.');
  expect(box().value).toBe('a@x.test, b@x.test, typo@');
  expect(saveButton().disabled).toBe(false);
});

it('keeps the typed list when the passkey is cancelled', async () => {
  answers = [{ status: 403, body: { ok: false, code: 'confirm', said: 'Confirm this with your passkey.' } }];
  passkey.confirmWithPasskey.mockResolvedValue('Cancelled. Nothing was approved.');
  await typeAndSave('a@x.test, b@x.test');
  expect(container.textContent).toContain('Cancelled.');
  expect(box().value).toBe('a@x.test, b@x.test');
  expect(saveButton().disabled).toBe(false);
});

it('shows the list as the Mac stored it after a save', async () => {
  answers = [{ status: 200, body: { ok: true, said: 'Saved.' }, stores: 'a@x.test, b@x.test' }];
  await typeAndSave('a@x.test;b@x.test  A@x.test');
  expect(box().value).toBe('a@x.test, b@x.test');
  expect(saveButton().disabled).toBe(true);
});
