import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AlertSettingsSchema } from '@/lib/alerts/settings';
import { requiresApprovalAuthority } from '@/lib/security/approvalAuthority';
import { ALERT_LINK_EVENT } from '../AlertListener';
import { AlertSettingsPage } from '../AlertSettingsPage';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const view = (settings: unknown = AlertSettingsSchema.parse({})) => ({ settings, has: { smtpPassword: false, ntfyToken: false }, serverMailbox: { host: 'smtp.x.test', user: 'alerts@x.test' }, canSendEmail: true, problem: null });
let calls: Array<{ url: string; method: string; body?: { settings?: unknown } }> = [];
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    return Response.json(url.endsWith('/test') ? { message: 'Sent to you.' } : view(body?.settings));
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<AlertSettingsPage />));
  await act(async () => undefined);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const button = (text: string, within: Element = container) => [...within.querySelectorAll('button')].find((item) => item.textContent === text || item.getAttribute('aria-label') === text)!;
const labelled = (text: string) => {
  const label = [...container.querySelectorAll('label')].find((item) => item.textContent?.startsWith(text))!;
  return (label.htmlFor ? document.getElementById(label.htmlFor) : label.querySelector('input')) as HTMLInputElement;
};
const click = (element: HTMLElement) => act(async () => element.click());
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

it('turns email on, saves it, and only then offers a test', async () => {
  await click(labelled('Email'));
  await type(labelled('Send alerts to'), 'me@x.test');
  expect(labelled('Let me answer by replying').checked).toBe(true);
  const email = container.querySelector('section[aria-label="Email"]')!;
  expect(button('Send a test', email).disabled).toBe(true);
  await act(async () => container.querySelector('form')!.requestSubmit());
  expect(calls.at(-1)).toMatchObject({ method: 'PUT', body: { settings: { email: { enabled: true, to: 'me@x.test' } } } });
  expect(container.textContent).toContain('Saved.');
  await click(button('Send a test', email));
  expect(calls.at(-1)).toMatchObject({ url: '/api/alerts/test', body: { channel: 'email' } });
  expect(email.textContent).toContain('Sent to you.');
});

it('keeps the typed list when a save is refused, then shows the list as the server stored it', async () => {
  await click(labelled('Email'));
  await type(labelled('Send alerts to'), 'a@x.test;b@x.test, typo@');
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'Enter email addresses separated by commas, up to 10.' }, { status: 400 }));
  await act(async () => container.querySelector('form')!.requestSubmit());
  expect(container.textContent).toContain('Enter email addresses separated by commas');
  expect(labelled('Send alerts to').value).toBe('a@x.test;b@x.test, typo@');
  await type(labelled('Send alerts to'), 'a@x.test;b@x.test');
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(view(AlertSettingsSchema.parse({ email: { enabled: true, to: 'a@x.test;b@x.test' } }))));
  await act(async () => container.querySelector('form')!.requestSubmit());
  expect(labelled('Send alerts to').value).toBe('a@x.test, b@x.test');
});

it('says when the server cannot be reached, so alerts are not silently missing', async () => {
  expect(container.textContent).not.toContain('Alerts are paused');
  await act(async () => window.dispatchEvent(new CustomEvent(ALERT_LINK_EVENT, { detail: { paused: true } })));
  expect(container.textContent).toContain('Alerts are paused');
  await act(async () => window.dispatchEvent(new CustomEvent(ALERT_LINK_EVENT, { detail: { paused: false } })));
  expect(container.textContent).not.toContain('Alerts are paused');
});

it('names the topic that saving will stop alerts on, before the person saves it', async () => {
  await act(async () => root.unmount());
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(view(AlertSettingsSchema.parse({ ntfy: { topic: 'codoptic-old-topic-1234567890' } })))));
  root = createRoot(container);
  await act(async () => root.render(<AlertSettingsPage />));
  await act(async () => undefined);
  await click(labelled('Phone, through ntfy'));
  expect(container.textContent).not.toContain('Saving stops alerts');
  await click(button('Make a private topic'));
  expect(container.textContent).toContain('Saving stops alerts on codoptic-old-topic-1234567890');
  // Saving the page again clears the change kept in memory, so the next test starts from the saved settings.
  await act(async () => container.querySelector('form')!.requestSubmit());
});

it('makes a topic nobody can guess', async () => {
  await click(labelled('Phone, through ntfy'));
  await click(button('Make a private topic'));
  expect(labelled('Topic').value).toMatch(/^codoptic-[0-9a-f]{24}$/);
});

it('needs the person’s own browser session to change who is alerted', () => {
  expect(requiresApprovalAuthority('/api/alerts/settings')).toBe(true);
  expect(requiresApprovalAuthority('/api/alerts/test')).toBe(true);
});
