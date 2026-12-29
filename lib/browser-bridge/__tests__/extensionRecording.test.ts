/**
 * The browser extension's background script, run in a sandbox with a fake browser: one tab recorded at a time, redacted
 * steps only, the ten-minute stop, and every way a recording ends. The real extension is loaded, not a copy of it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DIR = path.join(process.cwd(), 'extensions/browser');
const read = (file: string) => readFileSync(path.join(DIR, file), 'utf8');
const EXTENSION_URL = 'chrome-extension://ext/';

type Posted = Record<string, unknown>;
interface Harness {
  call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  sendPage(message: Record<string, unknown>, sender: Record<string, unknown>): void;
  posted: Posted[];
  scripts: Array<{ target: { tabId: number; frameIds?: number[] }; files?: string[]; func?: unknown }>;
  tabUpdated(id: number, changed: Record<string, unknown>, tab: Record<string, unknown>): void;
  tabRemoved(id: number): void;
  popup(message: Record<string, unknown>): void;
  disconnect(): void;
}

/** Loads background.js (and the redaction rules it imports) into a sandbox that has only the browser API these tests need. */
function load(): Harness {
  const posted: Posted[] = [];
  let portListener: (message: Posted) => void = () => undefined;
  let disconnectListener: () => void = () => undefined;
  const runtimeListeners: Array<(message: Posted, sender: Posted, reply: (value: unknown) => void) => unknown> = [];
  const updated: Array<(id: number, changed: Posted, tab: Posted) => unknown> = [];
  const removed: Array<(id: number) => unknown> = [];
  const scripts: Harness['scripts'] = [];
  const tabs = [
    { id: 7, windowId: 1, groupId: 3, url: 'https://shop.example.com/cart?token=abc#x', title: 'Cart' },
    { id: 9, windowId: 1, groupId: 3, url: 'https://crm.example.org/clients', title: 'CRM' },
    { id: 11, windowId: 1, groupId: -1, url: 'https://elsewhere.example.net/', title: 'Not shared' },
  ];
  const port = {
    postMessage: (message: Posted) => posted.push(message),
    onMessage: { addListener: (fn: typeof portListener) => { portListener = fn; } },
    onDisconnect: { addListener: (fn: typeof disconnectListener) => { disconnectListener = fn; } },
  };
  const chrome = {
    runtime: {
      id: 'ext', connectNative: () => port, getManifest: () => ({ version: '1.5.1' }), getURL: (file: string) => `${EXTENSION_URL}${file}`, lastError: undefined,
      onMessage: { addListener: (fn: (typeof runtimeListeners)[number]) => runtimeListeners.push(fn) },
      onStartup: { addListener: () => undefined }, onInstalled: { addListener: () => undefined },
    },
    storage: { local: { get: async () => ({}), set: async () => undefined } },
    alarms: { create: () => undefined, onAlarm: { addListener: () => undefined } },
    action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
    tabGroups: { query: async () => [{ id: 3, title: 'Codoptic', windowId: 1 }], update: async () => undefined },
    tabs: {
      query: async (query: { active?: boolean; groupId?: number }) => (query.active ? [tabs[0]] : tabs),
      get: async (id: number) => tabs.find((tab) => tab.id === id),
      group: async () => 3, ungroup: async () => undefined, update: async () => undefined, remove: async () => undefined,
      onCreated: { addListener: () => undefined },
      onRemoved: { addListener: (fn: (typeof removed)[number]) => removed.push(fn) },
      onUpdated: { addListener: (fn: (typeof updated)[number]) => updated.push(fn) },
    },
    scripting: { executeScript: async (args: Harness['scripts'][number]) => { scripts.push(args); return []; } },
    debugger: { onEvent: { addListener: () => undefined }, onDetach: { addListener: () => undefined }, sendCommand: async () => ({}) },
    windows: { update: async () => undefined },
  };
  const context: Record<string, unknown> = {
    chrome, navigator: {}, console, URL, Object, Array, Set, Map, Promise, JSON, String, Number, Date, RegExp, Error, Math,
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  };
  context.self = context;
  const sandbox = vm.createContext(context);
  context.importScripts = (file: string) => vm.runInContext(read(file), sandbox);
  vm.runInContext(read('background.js'), sandbox);
  let nextId = 1;
  const replies = new Map<number, Posted>();
  const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  return {
    posted,
    scripts,
    async call(method, params = {}) {
      const id = nextId++;
      portListener({ id, method, params });
      await settle();
      for (const message of posted) if (message.id === id) replies.set(id, message);
      return (replies.get(id) ?? {}) as Record<string, unknown>;
    },
    sendPage(message, sender) {
      runtimeListeners[0]!(message, sender, () => undefined);
    },
    tabUpdated(id, changed, tab) { for (const fn of updated) void fn(id, changed, tab); },
    tabRemoved(id) { for (const fn of removed) void fn(id); },
    popup(message) { runtimeListeners[0]!(message, { id: 'ext', url: `${EXTENSION_URL}popup.html` }, () => undefined); },
    disconnect: () => disconnectListener(),
  };
}

const recStopped = (posted: Posted[]) => posted.filter((message) => message.event === 'recStopped');
const recSteps = (posted: Posted[]) => posted.filter((message) => message.event === 'rec').map((message) => message.step);
const TOP = { tab: { id: 7 }, frameId: 0 };

let bridge: Harness;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  bridge = load();
  await new Promise((resolve) => setImmediate(resolve));
});
afterEach(() => vi.useRealTimers());

describe('one tab, watched on purpose', () => {
  it('starts on a shared tab, injects the recorder into its top frame only, and sends the page without its query string', async () => {
    const reply = await bridge.call('record', { tabId: 7, on: true });
    expect(reply.result).toMatchObject({ ok: true, address: 'https://shop.example.com/cart' });
    expect(bridge.scripts[0]).toEqual({ target: { tabId: 7, frameIds: [0] }, files: ['redact.js', 'recorder.js'] });
    expect(bridge.posted.find((m) => m.event === 'rec')).toEqual({ event: 'rec', tabId: 7, step: { kind: 'page', address: 'https://shop.example.com/cart' } });
  });

  it('refuses a tab that is not shared, and a second tab while one is recorded', async () => {
    expect((await bridge.call('record', { tabId: 11, on: true })).error).toMatchObject({ code: 'noTab' });
    await bridge.call('record', { tabId: 7, on: true });
    expect((await bridge.call('record', { tabId: 9, on: true })).error).toMatchObject({ code: 'busy' });
  });

  it('keeps only steps from the top frame of the recorded tab; private-looking steps become placeholders', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.posted.length = 0;
    bridge.sendPage({ codopticRecord: { kind: 'click', role: 'button', name: 'Save' } }, TOP);
    bridge.sendPage({ codopticRecord: { kind: 'click', role: 'button', name: 'Save' } }, { tab: { id: 7 }, frameId: 4 });
    bridge.sendPage({ codopticRecord: { kind: 'click', role: 'button', name: 'Save' } }, { tab: { id: 9 }, frameId: 0 });
    bridge.sendPage({ codopticRecord: { kind: 'fill', label: 'Client name', value: 'Jane Smith' } }, TOP);
    bridge.sendPage({ codopticRecord: { kind: 'fill', label: 'Card number' } }, TOP);
    bridge.sendPage({ codopticRecord: { kind: 'click', role: 'button', name: 'Show password' } }, TOP);
    bridge.sendPage({ codopticRecord: { kind: 'choose', role: 'combobox', name: 'Plan', choice: 'Pro' } }, TOP);
    // A private-looking step is a placeholder with no words in it, never silently gone.
    expect(recSteps(bridge.posted)).toEqual([
      { kind: 'click', role: 'button', name: 'Save' },
      { kind: 'skipped' },
      { kind: 'skipped' },
      { kind: 'skipped' },
      { kind: 'choose', role: 'combobox', name: 'Plan', choice: 'Pro' },
    ]);
    expect(JSON.stringify(bridge.posted)).not.toContain('Jane');
  });

  it('sends the new address when the page loads another, and watches the new page', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.posted.length = 0;
    bridge.tabUpdated(7, { status: 'loading' }, { url: 'https://shop.example.com/checkout?x=1' });
    expect(bridge.scripts).toHaveLength(1);
    bridge.tabUpdated(7, { status: 'complete' }, { url: 'https://shop.example.com/checkout?x=1#pay' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(bridge.scripts).toHaveLength(2);
    expect(recSteps(bridge.posted)).toEqual([{ kind: 'page', address: 'https://shop.example.com/checkout' }]);
  });
});

describe('pages that change address without a full load', () => {
  it('records each new address of the watched tab once, with the same address rules, and no re-injection', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.posted.length = 0;
    bridge.tabUpdated(7, { url: 'https://shop.example.com/app/orders?page=2' }, { url: 'https://shop.example.com/app/orders?page=2' });
    bridge.tabUpdated(7, { url: 'https://shop.example.com/app/orders?page=3' }, { url: 'https://shop.example.com/app/orders?page=3' });
    bridge.tabUpdated(7, { url: 'https://shop.example.com/app/orders/9#top' }, { url: 'https://shop.example.com/app/orders/9#top' });
    bridge.tabUpdated(7, { url: 'chrome://settings' }, { url: 'chrome://settings' });
    expect(recSteps(bridge.posted)).toEqual([
      { kind: 'page', address: 'https://shop.example.com/app/orders' },
      { kind: 'page', address: 'https://shop.example.com/app/orders/9' },
    ]);
    expect(bridge.scripts).toHaveLength(1);
  });

  it('ignores address changes in a tab that is not being recorded', () => {
    bridge.tabUpdated(9, { url: 'https://crm.example.org/other' }, { url: 'https://crm.example.org/other' });
    expect(recSteps(bridge.posted)).toEqual([]);
  });
});

describe('every way a recording ends', () => {
  it('stops by itself after ten minutes, and says so', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    vi.advanceTimersByTime(10 * 60_000 - 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(recStopped(bridge.posted)).toHaveLength(0);
    vi.advanceTimersByTime(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(recStopped(bridge.posted)).toEqual([{ event: 'recStopped', tabId: 7, why: 'timeout' }]);
    expect(bridge.scripts.at(-1)).toMatchObject({ target: { tabId: 7, frameIds: [0] } });
    expect(bridge.scripts.at(-1)?.func).toBeTypeOf('function');
  });

  it('stops when the tab closes', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.tabRemoved(7);
    await new Promise((resolve) => setImmediate(resolve));
    expect(recStopped(bridge.posted)).toEqual([{ event: 'recStopped', tabId: 7, why: 'closed' }]);
  });

  it('stops when the bridge to Codoptic goes: the page is released, and Codoptic hears of it from the closed link', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.disconnect();
    await new Promise((resolve) => setImmediate(resolve));
    // The link is gone, so nothing can be sent; the screen ends the recording when the link closes.
    expect(recStopped(bridge.posted)).toEqual([]);
    expect(bridge.scripts.at(-1)).toMatchObject({ target: { tabId: 7, frameIds: [0] } });
    expect(bridge.scripts.at(-1)?.func).toBeTypeOf('function');
  });

  it('a server restart releases the page: its mark and listeners are taken out, and nothing more is kept', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.posted.length = 0;
    bridge.disconnect();
    await new Promise((resolve) => setImmediate(resolve));
    const release = bridge.scripts.at(-1);
    expect(release).toMatchObject({ target: { tabId: 7, frameIds: [0] } });
    expect(String(release?.func)).toContain('__codopticRecorderStop');
    bridge.sendPage({ codopticRecord: { kind: 'click', role: 'button', name: 'Save' } }, TOP);
    expect(recSteps(bridge.posted)).toEqual([]);
  });

  it('stops when the person pauses Codoptic in the browser, and stopping is always allowed', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.popup({ do: 'pause' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(recStopped(bridge.posted)).toEqual([{ event: 'recStopped', tabId: 7, why: 'paused' }]);
  });

  it('stops from the popup, and from Codoptic', async () => {
    await bridge.call('record', { tabId: 7, on: true });
    bridge.popup({ do: 'stopRecording' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(recStopped(bridge.posted)).toEqual([{ event: 'recStopped', tabId: 7, why: 'asked' }]);
    bridge.posted.length = 0;
    await bridge.call('record', { tabId: 7, on: true });
    expect((await bridge.call('record', { tabId: 7, on: false })).result).toEqual({ ok: true });
    expect(recStopped(bridge.posted)).toEqual([{ event: 'recStopped', tabId: 7, why: 'asked' }]);
  });
});
