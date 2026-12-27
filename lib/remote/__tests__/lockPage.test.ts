// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SERVICE_WORKER } from '../lockPage';

/** Runs the worker's script against a fake `self`, and returns the notification click handler it registers. */
function worker(clients: Array<{ url: string; focus?: () => Promise<void>; postMessage?: (value: unknown) => void; navigate?: (url: string) => Promise<void> }>) {
  const listeners: Record<string, (event: unknown) => void> = {};
  const opened: string[] = [];
  const self = {
    location: { origin: 'https://codoptic.example' },
    addEventListener: (name: string, handler: (event: unknown) => void) => { listeners[name] = handler; },
    skipWaiting: () => undefined,
    clients: {
      claim: async () => undefined,
      matchAll: async () => clients.map((client) => ({ focus: async () => undefined, ...client })),
      openWindow: async (url: string) => { opened.push(url); },
    },
  };
  new Function('self', SERVICE_WORKER)(self);
  const click = async (path: string) => {
    let pending: Promise<unknown> = Promise.resolve();
    listeners.notificationclick!({ notification: { close: () => undefined, data: { path } }, waitUntil: (work: Promise<unknown>) => { pending = work; } });
    await pending;
  };
  return { click, opened };
}

describe('the notification worker', () => {
  it('asks an open phone page to change its place, so nothing typed in it is reloaded away', async () => {
    const messages: unknown[] = [];
    let navigated = false;
    const { click, opened } = worker([{ url: 'https://codoptic.example/phone?tab=new', postMessage: (value) => messages.push(value), navigate: async () => { navigated = true; } }]);
    await click('/phone?run=run%3A1');
    expect(messages).toEqual([{ type: 'open', path: '/phone?run=run%3A1' }]);
    expect(navigated).toBe(false);
    expect(opened).toEqual([]);
  });

  it('opens a new window when no phone page is open', async () => {
    const { click, opened } = worker([]);
    await click('/phone?run=run%3A2');
    expect(opened).toEqual(['https://codoptic.example/phone?run=run%3A2']);
  });

  it('never opens another site, even when the notification names one', async () => {
    const messages: unknown[] = [];
    const { click, opened } = worker([{ url: 'https://codoptic.example/phone', postMessage: (value) => messages.push(value) }]);
    await click('https://elsewhere.example/phone');
    expect(messages).toEqual([]);
    expect(opened).toEqual([]);
  });
});
