import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { openRelay, type Relay } from '../relay';
import type { BrowserDriver } from '../types';

const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
let tell: (message: Record<string, unknown>) => void = () => undefined;
const driver: BrowserDriver = {
  browser: 'chrome', realInput: true,
  onTab: (_tab, listener) => { tell = listener; return () => { tell = () => undefined; }; },
  async call<T>(method: string, params?: Record<string, unknown>) {
    calls.push({ method, params });
    if (method === 'open') return { tabId: 7, url: 'http://localhost:1/', title: '' } as T;
    if (method === 'relay') return { targetInfo: { targetId: 'T', type: 'page' } } as T;
    if (method === 'cdp' && params?.method === 'Bad') throw new Error('not allowed');
    return { value: 1 } as T;
  },
};
let relay: Relay | undefined;
afterEach(async () => { await relay?.close(); relay = undefined; calls.length = 0; });
const connect = (address: string, headers = {}) => new Promise<WebSocket>((resolve, reject) => { const ws = new WebSocket(address, { headers }); ws.once('open', () => resolve(ws)); ws.once('error', reject); });
const ask = (ws: WebSocket, message: object) => new Promise<Record<string, unknown>>((resolve) => { ws.on('message', function hear(raw) { const got = JSON.parse(String(raw)) as Record<string, unknown>; if (got.id === (message as { id: number }).id) { ws.off('message', hear); resolve(got); } }); ws.send(JSON.stringify(message)); });

describe('the relay for page tests', () => {
  it('lets in one caller who knows its name, and no web page', async () => {
    relay = await openRelay(driver, 'http://localhost:1/');
    const { origin } = new URL(relay.endpoint.replace('ws:', 'http:'));
    await expect(connect(origin.replace('http:', 'ws:') + '/')).rejects.toThrow();
    await expect(connect(relay.endpoint, { origin: 'https://evil.test' })).rejects.toThrow();
    const ws = await connect(relay.endpoint);
    await expect(connect(relay.endpoint)).rejects.toThrow();
    ws.terminate();
  });

  it('shows one tab, passes its commands and events on, and closes it', async () => {
    relay = await openRelay(driver, 'http://localhost:1/');
    const ws = await connect(relay.endpoint);
    const heard: Array<Record<string, unknown>> = [];
    ws.on('message', (raw) => heard.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await ask(ws, { id: 1, method: 'Target.setAutoAttach', params: {} });
    const { sessionId } = heard.find((message) => message.method === 'Target.attachedToTarget')!.params as { sessionId: string };
    expect(await ask(ws, { id: 2, sessionId, method: 'Page.enable' })).toMatchObject({ result: { value: 1 } });
    expect(calls.at(-1)).toMatchObject({ method: 'cdp', params: { tabId: 7, method: 'Page.enable' } });
    expect(await ask(ws, { id: 3, sessionId, method: 'Bad' })).toMatchObject({ error: { message: 'not allowed' } });
    tell({ event: 'cdp', tabId: 7, method: 'Page.loadEventFired', params: {} });
    await ask(ws, { id: 4, method: 'Browser.getVersion' });
    expect(heard).toContainEqual({ sessionId, method: 'Page.loadEventFired', params: {} });
    await relay.close();
    expect(calls.slice(-2)).toEqual([{ method: 'relay', params: { tabId: 7, off: true } }, { method: 'close', params: { tabId: 7 } }]);
  });
});
