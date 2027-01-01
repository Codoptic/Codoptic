// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectionsPanel } from '../ConnectionsPanel';
import type { Act } from '../shared';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tic = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 } as const;
const settings = { briefAt: null, checkin: null, quiet: null, watches: [] };

const telegramOff = { configured: false, paired: false, state: 'off', pairing: { pending: false } };
const mailOff = {
  configured: false, state: 'off', repliesThisHour: 0, replyLimit: 20,
  counts: { fromOwner: 0, replied: 0, held: 0, failed: 0, fromOthers: 0, unverified: 0, automatic: 0, own: 0 },
};
const googleOff = { configured: false, connected: false };
const slackOff = { configured: { bot: false, app: false }, paired: false, state: 'off', pairing: { pending: false }, ignored: 0 };

type Sent = { url: string; method: string; body: Record<string, unknown> | null };
let sent: Sent[];
let answers: (url: string, method: string, body: Record<string, unknown> | null) => unknown;
let container: HTMLDivElement;
let root: Root;
let onAct: ReturnType<typeof vi.fn>;

function fetchStub(url: string, init?: RequestInit) {
  const method = init?.method ?? 'GET';
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  sent.push({ url, method, body });
  const payload = answers(url, method, body);
  return Promise.resolve({ ok: true, status: 200, json: async () => payload } as unknown as Response);
}

function defaults(url: string, method: string) {
  if (url === '/api/tic/telegram') return telegramOff;
  if (url === '/api/tic/slack') return slackOff;
  if (url === '/api/tic/email') return mailOff;
  if (url === '/api/tic/google') return googleOff;
  return method === 'GET' ? {} : { ok: true };
}

async function render(props: Partial<React.ComponentProps<typeof ConnectionsPanel>> = {}) {
  await act(async () => {
    root.render(
      <ConnectionsPanel tic={tic} settings={settings} mac live act={onAct as unknown as Act} {...props} />,
    );
  });
  await flush();
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const headings = () => Array.from(container.querySelectorAll('h3')).map((item) => item.textContent?.trim());
const textOf = () => container.textContent ?? '';

/** The input inside a labelled field, found by its label words. */
function fieldFor(label: string): HTMLInputElement {
  const wrap = Array.from(container.querySelectorAll('label')).find((item) => item.textContent?.trim().startsWith(label));
  const input = wrap?.querySelector('input');
  if (!input) throw new Error(`No field: ${label}`);
  return input;
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function buttonNamed(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
  if (!found) throw new Error(`No button: ${label}`);
  return found;
}

beforeEach(() => {
  sent = [];
  answers = (url, method) => defaults(url, method);
  onAct = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => fetchStub(url, init)));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Connections on the Mac', () => {
  it('shows Apple apps, Telegram, email, Google and the model', async () => {
    await render();
    expect(headings()).toEqual(['Apple apps', 'Telegram', 'Slack', 'WhatsApp', 'Email', 'Google', 'Sign-in', 'Register a Google app, once', 'The model on this Mac']);
    expect(textOf()).toContain('macOS asks your permission for each app');
    expect(textOf()).toContain('System Settings, Privacy & Security, then Automation');
  });

  it('gives the Telegram steps, a password box for the token, and the pairing line', async () => {
    answers = (url, method) => (url === '/api/tic/telegram' && method === 'GET' ? { ...telegramOff, configured: true } : defaults(url, method));
    await render();
    expect(textOf()).toContain('In Telegram, open @BotFather.');
    expect(textOf()).toContain('Send /newbot');
    expect(fieldFor('Bot token').type).toBe('password');
  });

  it('clears the bot token box once it is sent, and sends it only in the body', async () => {
    await render();
    const input = fieldFor('Bot token');
    typeInto(input, '123456:ABCDEFGHIJKLMNOP');
    const form = input.closest('form')!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    const post = sent.find((item) => item.method === 'POST' && item.url === '/api/tic/telegram');
    expect(post?.body).toEqual({ do: 'token', token: '123456:ABCDEFGHIJKLMNOP' });
    expect(post?.url).not.toContain('123456');
    expect(fieldFor('Bot token').value).toBe('');
  });

  it('shows a large pairing code and says to send it', async () => {
    answers = (url, method, body) => {
      if (url === '/api/tic/telegram' && method === 'GET') return { ...telegramOff, configured: true };
      if (url === '/api/tic/telegram' && body?.do === 'pair') return { ok: true, code: 'K7Q2MX', expiresAt: Date.now() + 3_600_000 };
      return defaults(url, method);
    };
    await render();
    await act(async () => { buttonNamed('Get a pairing code').click(); });
    await flush();
    expect(textOf()).toContain('Send this code to your bot.');
  });

  it('opens the Google address in a new tab without a referrer or opener', async () => {
    answers = (url, method, body) => {
      if (url === '/api/tic/google' && method === 'GET') return { configured: true, connected: false };
      if (url === '/api/tic/google' && body?.do === 'connect') return { ok: true, url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc' };
      return defaults(url, method);
    };
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    await render();
    await act(async () => { buttonNamed('Sign in to Google').click(); });
    await flush();
    expect(opened).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=abc', '_blank', 'noopener');
  });

  it('lists the Google steps, including the six APIs and the 7-day sign-out', async () => {
    await render();
    expect(container.querySelector('a[href="https://console.cloud.google.com/apis/library"]')).not.toBeNull();
    for (const api of ['Gmail API', 'Google Calendar API', 'Google Drive API', 'Google Docs API', 'Google Sheets API', 'Google Slides API']) {
      expect(textOf()).toContain(api);
      expect(container.querySelector(`button[aria-label="Copy ${api}"]`)).not.toBeNull();
    }
    expect(textOf()).toContain('add your own address under test users');
    expect(textOf()).toContain('Google ends the sign-in every 7 days');
  });

  it('sends the email set-up with the password in the body and clears it', async () => {
    await render();
    const password = fieldFor('App password');
    typeInto(fieldFor("Tic's email address"), 'tic@example.com');
    typeInto(fieldFor('Your own email addresses'), 'Me@Example.com');
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Add address"]')!.click(); });
    typeInto(password, 'abcd efgh ijkl mnop');
    await act(async () => { password.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    const post = sent.find((item) => item.url === '/api/tic/email' && item.method === 'POST');
    expect(post?.body).toEqual({ do: 'setup', address: 'tic@example.com', password: 'abcd efgh ijkl mnop', ownerAddresses: ['me@example.com'] });
    expect(fieldFor('App password').value).toBe('');
  });

  it('names the Gmail app password page', async () => {
    await render();
    const link = container.querySelector('a[href="https://myaccount.google.com/apppasswords"]');
    expect(link?.textContent).toBe('myaccount.google.com/apppasswords');
    expect(link?.getAttribute('rel')).toContain('noopener');
    expect(textOf()).toContain('Turn on 2-Step Verification');
  });

  it('sends the Apple switch as a settings change', async () => {
    await render();
    const apple = container.querySelector('input[role="switch"]') as HTMLInputElement;
    await act(async () => { apple.click(); });
    expect(onAct).toHaveBeenCalledWith({ do: 'settings', tic: 'tic_1', change: { apple: { on: true } } });
  });

  it('saves an empty model address so Tic finds the model itself', async () => {
    await render({ settings: { ...settings, localEndpoint: 'http://127.0.0.1:9999' } });
    const endpoint = fieldFor('Model address');
    typeInto(endpoint, '');
    await act(async () => { endpoint.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(onAct).toHaveBeenCalledWith({ do: 'settings', tic: 'tic_1', change: { localEndpoint: '' } });
  });
});

describe('Connections on the phone', () => {
  it('shows only Apple apps and a note to use the Mac', async () => {
    await render({ mac: false });
    expect(headings()).toEqual(['Apple apps']);
    expect(textOf()).toContain('Set up Telegram, email and Google on your Mac.');
    expect(textOf()).not.toContain('BotFather');
    expect(fetch).not.toHaveBeenCalled();
  });
});
