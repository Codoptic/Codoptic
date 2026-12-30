/**
 * The server side of "Point at the preview": shared preview tabs, the start, the picks handed out by cursor, and the refusal
 * of an old extension. The browser is a fake driver, so nothing real is opened.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserError, type BrowserDriver } from '@/lib/browser-bridge/types';

vi.mock('@/lib/browser-bridge/session', () => ({ pickDriver: vi.fn() }));
vi.mock('@/lib/browser-bridge/bridge', () => ({ linkStatus: vi.fn(() => ({ connected: true, paused: false, extension: '1.6.0', profiles: 1 })) }));

import { linkStatus } from '@/lib/browser-bridge/bridge';
import { pickDriver } from '@/lib/browser-bridge/session';
import { pointedTabs, startPointing, stopPointing, takePicks } from '../session';

type Listener = (message: Record<string, unknown>) => void;
let listener: Listener = () => undefined;
let calls: Array<[string, Record<string, unknown>]> = [];
let tabs = [
  { tabId: 7, url: 'http://localhost:5173/settings?x=1', title: 'Preview' },
  { tabId: 9, url: 'https://crm.example.org/clients', title: 'CRM' },
];

function driver(): BrowserDriver {
  return {
    browser: 'chrome', realInput: true,
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push([method, params]);
      if (method === 'tabs') return tabs;
      if (method === 'point') return { ok: true };
      return {};
    },
    onTab: (_tabId: number, fn: Listener) => { listener = fn; return () => undefined; },
  } as BrowserDriver;
}

beforeEach(() => {
  calls = [];
  listener = () => undefined;
  vi.mocked(pickDriver).mockImplementation(() => driver());
  vi.mocked(linkStatus).mockImplementation(() => ({ connected: true, paused: false, extension: '1.6.0', profiles: 1 }));
});

const PICK = {
  kind: 'pick', note: 'make this bigger', tag: 'button', role: 'button', name: 'Save', text: 'Save', selector: '#save', selectorKind: 'id',
  box: { x: 20, y: 30, width: 120, height: 40 }, styles: { color: 'red' }, url: 'http://localhost:5173/settings?t=1', title: 'Settings', source: null,
  picture: null, vw: 1000, vh: 700, dpr: 1, blanks: [],
};

describe('which tab', () => {
  it('lists the shared tabs, marking the local preview', async () => {
    const result = await pointedTabs();
    expect(result).toEqual({ status: 'ok', tabs: [
      { tabId: 7, host: 'localhost:5173', title: 'Preview', local: true },
      { tabId: 9, host: 'crm.example.org', title: 'CRM', local: false },
    ] });
  });

  it('says what to do when nothing is shared', async () => {
    tabs = [];
    expect(await pointedTabs()).toMatchObject({ status: 'noTab' });
    tabs = [{ tabId: 7, url: 'http://localhost:5173/', title: 'Preview' }];
  });

  it('says so when no browser is connected', async () => {
    vi.mocked(pickDriver).mockImplementation(() => { throw new BrowserError('notConnected', 'not connected'); });
    expect(await pointedTabs()).toMatchObject({ status: 'notConnected' });
  });

  it('refuses an extension older than pointing', async () => {
    vi.mocked(linkStatus).mockImplementation(() => ({ connected: true, paused: false, extension: '1.5.2', profiles: 1 }));
    expect(await pointedTabs()).toMatchObject({ status: 'old' });
    expect(await startPointing(7)).toEqual({ error: expect.stringMatching(/older/) });
  });
});

describe('pointing', () => {
  it('starts on the tab asked for, and hands picks out by cursor, cleaned and numbered', async () => {
    expect(await startPointing(7)).toEqual({ ok: true });
    expect(calls).toContainEqual(['point', { tabId: 7, on: true }]);
    listener({ event: 'point', tabId: 7, pick: { ...PICK, picture: null } });
    listener({ event: 'point', tabId: 7, pick: { ...PICK, note: 'second', value: 'typed' } });
    const first = takePicks(0);
    expect(first.picks.map((p) => p.note)).toEqual(['make this bigger', 'second']);
    expect(first.picks[0]).not.toHaveProperty('value');
    expect(first.picks[0]!.url).toBe('http://localhost:5173/settings');
    expect(takePicks(first.next).picks).toEqual([]);
  });

  it('drops a pick that is not clean rather than passing it on', async () => {
    await startPointing(7);
    listener({ event: 'point', tabId: 7, pick: { ...PICK, box: { x: 'a' } } });
    expect(takePicks(0).picks).toEqual([]);
  });

  it('reports that pointing ended, and why', async () => {
    await startPointing(7);
    listener({ event: 'pointStopped', tabId: 7, why: 'ended' });
    expect(takePicks(0).ended).toBe('ended');
  });

  it('refuses a tab that is not shared, and never turns the picker on there', async () => {
    expect(await startPointing(11)).toEqual({ error: expect.stringMatching(/no longer shared/) });
    expect(calls.some(([method, params]) => method === 'point' && params.on === true)).toBe(false);
  });

  it('turns the picker off on the tab when stopped', async () => {
    await startPointing(7);
    await stopPointing();
    expect(calls).toContainEqual(['point', { tabId: 7, on: false }]);
    expect(takePicks(0).active).toBe(false);
  });

  it('passes on a notice from the browser once: a frame from another site cannot be pointed at', async () => {
    await startPointing(7);
    listener({ event: 'pointNotice', tabId: 7, why: 'otherSite' });
    expect(takePicks(0).notice).toBe('otherSite');
    expect(takePicks(0).notice).toBeNull();
  });

  it('ends with the reason when the page was left, so the composer can say why', async () => {
    await startPointing(7);
    listener({ event: 'pointStopped', tabId: 7, why: 'left' });
    expect(takePicks(0)).toMatchObject({ ended: 'left', active: false });
  });
});
