import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requiresApprovalAuthority } from '@/lib/security/approvalAuthority';
import { BrowsersSettings } from '../BrowsersSettings';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const off = { setUp: false, connected: false, paused: false, profiles: 0, installed: true };
let chrome: Record<string, unknown>;
let posts: Array<Record<string, unknown>>;
let container: HTMLDivElement;
let root: Root;
const view = () => ({ supported: true, defaultBrowser: 'chrome', extensionFolder: '/x/Codoptic extension', extensionVersion: '1.0.0', browsers: [{ id: 'chrome', name: 'Google Chrome', ...off, ...chrome }, { id: 'safari', name: 'Safari', ...off }] });

beforeEach(async () => {
  vi.useFakeTimers();
  chrome = {};
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.body) { const body = JSON.parse(String(init.body)) as Record<string, unknown>; posts.push(body); if (body.do === 'connect') chrome = { setUp: true }; }
    return Response.json(view());
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<BrowsersSettings />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const buttons = (text: string) => [...document.querySelectorAll('button')].filter((item) => item.textContent === text);

it('leads from Connect through the steps, and notices the browser by itself', async () => {
  await act(async () => buttons('Connect')[0]!.click());
  expect(posts).toEqual([{ do: 'connect', browser: 'chrome' }]);
  expect(container.textContent).toContain('Turn on Developer mode');
  chrome = { setUp: true, connected: true, extension: '1.0.0', profiles: 1 };
  await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
  expect(container.textContent).toContain('Google Chrome is connected.');
});

it('says what Safari’s setting allows before turning it on', async () => {
  await act(async () => buttons('Connect')[1]!.click());
  expect(posts).toEqual([]);
  expect(document.body.textContent).toContain('can run code in your signed-in pages');
  await act(async () => buttons('Turn on')[0]!.click());
  expect(posts).toEqual([{ do: 'connect', browser: 'safari' }]);
});

it('needs the person’s own browser session to connect a browser', () => {
  expect(requiresApprovalAuthority('/api/browsers')).toBe(true);
});
