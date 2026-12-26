import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import type { BrowserDriver, TabBrief } from './types';

/**
 * Lets the page tests, written for Playwright, run in one tab of the person's browser. Playwright speaks to a socket on this
 * Mac that exists for one connection, under a name nobody else is told; the extension carries each command out in that tab
 * alone and refuses those that reach further.
 */
export interface Relay {
  endpoint: string;
  browser: BrowserDriver['browser'];
  driver: BrowserDriver;
  tab: TabBrief;
  close: () => Promise<void>;
}

interface Command { id: number; method: string; params?: Record<string, unknown>; sessionId?: string }
const SESSION = 'codoptic-tab';

export async function openRelay(driver: BrowserDriver, url: string): Promise<Relay> {
  if (!driver.onTab) throw new Error('This browser cannot be used for page tests.');
  const tab = await driver.call<TabBrief>('open', { url });
  const { targetInfo } = await driver.call<{ targetInfo: Record<string, unknown> }>('relay', { tabId: tab.tabId }).catch(async (error: unknown) => {
    // An extension older than 1.3 cannot do this, and its tab would be left behind.
    await driver.call('close', { tabId: tab.tabId }).catch(() => undefined);
    throw error;
  });
  const name = `/${randomBytes(32).toString('base64url')}`;
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  let client: WebSocket | null = null;
  const send = (message: object) => { if (client?.readyState === 1) client.send(JSON.stringify(message)); };
  const off = driver.onTab(tab.tabId, (message) => {
    if (message.event === 'cdp') send({ sessionId: message.sessionId ?? SESSION, method: message.method, params: message.params });
    if (message.event === 'cdpGone') send({ method: 'Target.detachedFromTarget', params: { sessionId: SESSION, targetId: targetInfo.targetId } });
  });
  const answer = async ({ method, params, sessionId }: Command): Promise<unknown> => {
    if (!sessionId) {
      if (method === 'Browser.getVersion') return { protocolVersion: '1.3', product: 'Chrome/Codoptic', revision: '', userAgent: '', jsVersion: '' };
      if (method === 'Target.setAutoAttach') {
        send({ method: 'Target.attachedToTarget', params: { sessionId: SESSION, targetInfo: { ...targetInfo, attached: true }, waitingForDebugger: false } });
        return {};
      }
      if (method === 'Target.getTargetInfo') return { targetInfo };
      return {};
    }
    return driver.call('cdp', { tabId: tab.tabId, method, params: params ?? {}, ...(sessionId === SESSION ? {} : { sessionId }) });
  };
  server.on('upgrade', (req, socket, head) => {
    if (client || req.url !== name || req.headers.origin) return void socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => {
      client = ws;
      server.close();
      ws.on('message', (raw) => {
        let command: Command;
        try { command = JSON.parse(String(raw)) as Command; } catch { return ws.close(); }
        void answer(command).then(
          (result) => send({ id: command.id, sessionId: command.sessionId, result: result ?? {} }),
          (error: Error) => send({ id: command.id, sessionId: command.sessionId, error: { code: -32000, message: error.message } }),
        );
      });
    });
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return {
    browser: driver.browser,
    driver,
    endpoint: `ws://127.0.0.1:${(server.address() as AddressInfo).port}${name}`,
    tab,
    close: async () => {
      off();
      client?.terminate();
      server.close();
      await driver.call('relay', { tabId: tab.tabId, off: true }).catch(() => undefined);
      await driver.call('close', { tabId: tab.tabId }).catch(() => undefined);
    },
  };
}
