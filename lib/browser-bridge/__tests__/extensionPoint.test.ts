/**
 * The "point" command in the extension's background script, run in a sandbox with a fake browser. It may only work on a tab
 * the person shared, a picked element is cleaned before it leaves the browser, and the picture is left out when it cannot be taken.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';

const DIR = path.join(process.cwd(), 'extensions/browser');
const read = (file: string) => readFileSync(path.join(DIR, file), 'utf8');
type Posted = Record<string, any>;

function load(options: { captureFails?: boolean; frames?: Array<{ frameId: number; result: string }> } = {}) {
  const posted: Posted[] = [];
  const scripts: Posted[] = [];
  let portListener: (message: Posted) => void = () => undefined;
  const runtimeListeners: Array<(message: Posted, sender: Posted, reply: (value: unknown) => void) => unknown> = [];
  const updatedListeners: Array<(id: number, changed: Posted) => void> = [];
  const tabs = [
    { id: 7, windowId: 1, groupId: 3, active: true, url: 'http://localhost:5173/settings?x=1', title: 'Preview' },
    { id: 11, windowId: 1, groupId: -1, active: false, url: 'http://localhost:9999/', title: 'Not shared' },
    { id: 12, windowId: 1, groupId: 3, active: false, url: 'chrome://settings/', title: 'Settings' },
  ];
  const port = { postMessage: (message: Posted) => posted.push(message), onMessage: { addListener: (fn: typeof portListener) => { portListener = fn; } }, onDisconnect: { addListener: () => undefined } };
  const chrome = {
    runtime: {
      id: 'ext', connectNative: () => port, getManifest: () => ({ version: '1.6.0' }), getURL: (file: string) => `chrome-extension://ext/${file}`, lastError: undefined,
      onMessage: { addListener: (fn: (typeof runtimeListeners)[number]) => runtimeListeners.push(fn) },
      onStartup: { addListener: () => undefined }, onInstalled: { addListener: () => undefined },
    },
    storage: { local: { get: async () => ({}), set: async () => undefined } },
    alarms: { create: () => undefined, onAlarm: { addListener: () => undefined } },
    action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
    tabGroups: { query: async () => [{ id: 3, title: 'Codoptic', windowId: 1 }], update: async () => undefined },
    tabs: {
      query: async (query: { active?: boolean }) => (query.active ? [tabs[0]] : tabs),
      get: async (id: number) => tabs.find((tab) => tab.id === id),
      group: async () => 3, ungroup: async () => undefined, update: async () => undefined, remove: async () => undefined,
      onCreated: { addListener: () => undefined }, onRemoved: { addListener: () => undefined }, onUpdated: { addListener: (fn: (typeof updatedListeners)[number]) => updatedListeners.push(fn) },
    },
    // The frames probe (no files, allFrames) answers with each frame's origin, as the browser does.
    scripting: { executeScript: async (args: Posted) => { scripts.push(args); return args.target?.allFrames && !args.files ? (options.frames ?? []) : []; } },
    debugger: { onEvent: { addListener: () => undefined }, onDetach: { addListener: () => undefined }, sendCommand: async () => ({}) },
    windows: { update: async () => undefined, get: async () => ({ type: 'normal' }) },
  };
  Object.assign(chrome.tabs, {
    captureVisibleTab: async () => {
      if (options.captureFails) throw new Error('Tab is not active');
      return 'data:image/jpeg;base64,/9j/AA==';
    },
  });
  const context: Record<string, unknown> = {
    chrome, navigator: {}, console, URL, Object, Array, Set, Map, Promise, JSON, String, Number, Date, RegExp, Error, Math, Boolean,
    setTimeout, clearTimeout, setInterval, clearInterval, crypto: globalThis.crypto,
    fetch: async () => ({ blob: async () => new Blob([new Uint8Array([0xff, 0xd8])]) }),
    btoa, Blob, Uint8Array,
    createImageBitmap: async () => ({ width: 1000, height: 700, close: () => undefined }),
    // The picture: a canvas of the crop, whose bytes are the JPEG start the test expects back.
    OffscreenCanvas: class {
      width: number; height: number;
      constructor(width: number, height: number) { this.width = width; this.height = height; }
      getContext() { return { drawImage: () => undefined, fillRect: () => undefined, fillStyle: '' }; }
      async convertToBlob() { return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0x00])]); }
    },
  };
  context.self = context;
  const sandbox = vm.createContext(context);
  context.importScripts = (...files: string[]) => files.forEach((file) => vm.runInContext(read(file), sandbox));
  vm.runInContext(read('background.js'), sandbox);
  let nextId = 1;
  const settle = async () => { for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  return {
    posted,
    scripts,
    async call(method: string, params: Posted = {}) {
      const id = nextId++;
      portListener({ id, method, params });
      await settle();
      return posted.find((m) => m.id === id) ?? {};
    },
    async page(message: Posted, sender: Posted) {
      await runtimeListeners[0]!(message, sender, () => undefined);
      await settle();
    },
    /** A tab's status change: "loading" when the page is left or reloaded. */
    async tabChanged(id: number, changed: Posted) {
      for (const fn of updatedListeners) fn(id, changed);
      await settle();
    },
  };
}

const PICK = {
  kind: 'pick', note: 'make this bigger', tag: 'button', role: 'button', name: 'Save', text: 'Save', selector: '#save', selectorKind: 'id',
  box: { x: 20, y: 30, width: 120, height: 40 }, styles: { color: 'rgb(0, 0, 0)' }, url: 'http://localhost:5173/settings', vw: 1000, vh: 700, dpr: 1, blanks: [], value: 'typed',
};
let bridge: ReturnType<typeof load>;
beforeEach(() => { bridge = load(); });

describe('starting and stopping on a shared tab only', () => {
  it('injects the pointer into the top frame of a shared preview tab', async () => {
    const reply = await bridge.call('point', { tabId: 7, on: true });
    expect(reply.result).toMatchObject({ ok: true });
    expect(bridge.scripts[0]).toEqual({ target: { tabId: 7, frameIds: [0] }, files: ['redact.js', 'pointCollect.js', 'pointer.js'] });
  });

  it('refuses a tab that is not shared, and injects nothing', async () => {
    expect((await bridge.call('point', { tabId: 11, on: true })).error).toMatchObject({ code: 'noTab' });
    expect(bridge.scripts).toHaveLength(0);
  });

  it('refuses a shared tab that is not a web page', async () => {
    expect((await bridge.call('point', { tabId: 12, on: true })).error).toMatchObject({ code: 'notWeb' });
  });
});

describe('what a pick sends on', () => {
  it('posts the cleaned pick with its picture to the tab it came from', async () => {
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.page({ codopticPoint: PICK }, { tab: { id: 7 }, frameId: 0, id: 'ext', url: 'chrome-extension://ext/x' });
    const event = bridge.posted.find((m) => m.event === 'point');
    expect(event).toBeDefined();
    expect(event!.tabId).toBe(7);
    expect(event!.pick).toMatchObject({ note: 'make this bigger', name: 'Save', url: 'http://localhost:5173/settings', selector: '#save' });
    expect(event!.pick).not.toHaveProperty('value');
    expect(event!.pick.picture).toEqual({ mediaType: 'image/jpeg', data: '/9j/AA==' });
  });

  it('still sends the pick, without a picture, when the browser cannot take one', async () => {
    bridge = load({ captureFails: true });
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.page({ codopticPoint: PICK }, { tab: { id: 7 }, frameId: 0, id: 'ext' });
    const event = bridge.posted.find((m) => m.event === 'point');
    expect(event!.pick.picture).toBeNull();
    expect(event!.pick.name).toBe('Save');
  });

  it('ignores picks from a tab that is not being pointed at, or from a frame inside the page', async () => {
    await bridge.page({ codopticPoint: PICK }, { tab: { id: 7 }, frameId: 0, id: 'ext' });
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.page({ codopticPoint: PICK }, { tab: { id: 7 }, frameId: 3, id: 'ext' });
    expect(bridge.posted.filter((m) => m.event === 'point')).toHaveLength(0);
  });

  it('tells Codoptic when the person ended pointing', async () => {
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.page({ codopticPoint: { kind: 'ended' } }, { tab: { id: 7 }, frameId: 0, id: 'ext' });
    expect(bridge.posted.find((m) => m.event === 'pointStopped')).toEqual({ event: 'pointStopped', tabId: 7, why: 'ended' });
  });
});

describe('a frame of the same site inside the shared tab', () => {
  const SAME = { frameId: 3, result: 'http://localhost:5173' };
  const OTHER = { frameId: 4, result: 'https://ads.example.net' };

  it('is pointed at too, and only the same-site frames get the picker', async () => {
    bridge = load({ frames: [SAME, OTHER] });
    await bridge.call('point', { tabId: 7, on: true });
    expect(bridge.scripts).toContainEqual({ target: { tabId: 7, frameIds: [3] }, files: ['redact.js', 'pointCollect.js', 'pointer.js'] });
    expect(bridge.scripts.some((call) => call.target?.frameIds?.includes(4))).toBe(false);
  });

  it('gives a pick from that frame its box in the top window, and posts it to the tab', async () => {
    bridge = load({ frames: [SAME] });
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.page({ codopticPoint: { ...PICK, frames: [{ left: 100, top: 50 }], vw: 1000, vh: 700 } }, { tab: { id: 7 }, frameId: 3, id: 'ext', url: 'http://localhost:5173/widget' });
    const event = bridge.posted.find((m) => m.event === 'point');
    expect(event!.pick.box).toEqual({ x: 120, y: 80, width: 120, height: 40 });
  });

  it('ignores a pick from a frame that was not pointed at', async () => {
    bridge = load({ frames: [SAME] });
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.page({ codopticPoint: PICK }, { tab: { id: 7 }, frameId: 4, id: 'ext', url: 'https://ads.example.net/' });
    expect(bridge.posted.filter((m) => m.event === 'point')).toHaveLength(0);
  });

  it('turns the picker off in those frames too, when pointing stops', async () => {
    bridge = load({ frames: [SAME] });
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.call('point', { tabId: 7, on: false });
    expect(bridge.scripts.some((call) => call.target?.frameIds?.includes(3) && call.func)).toBe(true);
  });

  it('tells Codoptic when the person clicks a frame from another site, which cannot be pointed at', async () => {
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.page({ codopticPoint: { kind: 'notice', why: 'otherSite' } }, { tab: { id: 7 }, frameId: 0, id: 'ext' });
    expect(bridge.posted.find((m) => m.event === 'pointNotice')).toEqual({ event: 'pointNotice', tabId: 7, why: 'otherSite' });
  });
});

describe('leaving the page ends pointing', () => {
  it('ends it when the page starts to load again, rather than carrying it to the next page', async () => {
    await bridge.call('point', { tabId: 7, on: true });
    await bridge.tabChanged(7, { status: 'loading' });
    expect(bridge.posted.find((m) => m.event === 'pointStopped')).toEqual({ event: 'pointStopped', tabId: 7, why: 'left' });
    const before = bridge.scripts.length;
    await bridge.tabChanged(7, { status: 'complete' });
    expect(bridge.scripts.slice(before).some((call) => call.files?.includes('pointer.js'))).toBe(false);
  });
});
