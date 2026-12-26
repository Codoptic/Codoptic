import type net from 'node:net';
import { processShared } from '@/lib/processShared';
import { LineRpc, listenPrivately } from './rpc';
import { nameOf, socketPath } from './paths';
import { BROWSER_IDS, BrowserError, type BrowserDriver, type BrowserId } from './types';

/**
 * Codoptic's end of the extension link: a file socket only this user can open, so no web page and no other computer can
 * reach it. The browser starts the helper for our extension's id alone (see install.ts), and the helper connects here.
 */
interface Link {
  rpc: LineRpc;
  browser: BrowserId | null;
  profile: string;
  version: string;
  extension: string;
  paused: boolean;
  connectedAt: number;
  lastUsedAt: number;
  /** Who wants what a tab sends by itself: its pictures, or a page test's events. */
  tabs: Map<number, Set<(message: Record<string, unknown>) => void>>;
}

const state = processShared('browserBridge', () => ({ server: null as net.Server | null, retry: undefined as NodeJS.Timeout | undefined, links: new Set<Link>(), updated: new Set<string>() }));

/** A server that is closing down still answers for a moment, and one try would leave every browser unconnected until the next restart. */
const TRY_AGAIN_MS = 2_000;

export async function startBridge(currentVersion?: string, allowed: (browser: BrowserId) => boolean = () => true): Promise<boolean> {
  if (state.server) return true;
  clearTimeout(state.retry);
  state.server = await listenPrivately(socketPath(), (socket) => accept(socket, allowed, currentVersion));
  if (!state.server && process.platform !== 'win32') {
    state.retry = setTimeout(() => void startBridge(currentVersion, allowed).catch((error: unknown) => console.error('[browsers] the browser link did not start', error)), TRY_AGAIN_MS);
    state.retry.unref();
  }
  return state.server !== null;
}

function accept(socket: net.Socket, allowed: (browser: BrowserId) => boolean, currentVersion?: string): void {
  const link: Link = { rpc: null!, browser: null, profile: '', version: '', extension: '', paused: false, connectedAt: Date.now(), lastUsedAt: 0, tabs: new Map() };
  link.rpc = new LineRpc(socket, 'The browser', (message) => heard(link, message, allowed, currentVersion), () => state.links.delete(link));
  state.links.add(link);
}

function heard(link: Link, message: Record<string, unknown>, allowed: (browser: BrowserId) => boolean, currentVersion?: string): void {
  if (message.event === 'hello') {
    link.browser = (BROWSER_IDS as readonly unknown[]).includes(message.browser) ? (message.browser as BrowserId) : null;
    // A browser sharing the helper file with a connected one can call too, without the person having connected it.
    if (!link.browser || !allowed(link.browser)) return void link.rpc.socket.destroy();
    link.profile = String(message.profile ?? '').slice(0, 64);
    link.version = String(message.version ?? '').slice(0, 20);
    link.extension = String(message.extension ?? '').slice(0, 20);
    link.paused = message.paused === true;
    // Codoptic keeps the folder up to date, so an older extension only has to read it again. Once: one loaded from another folder would never change.
    const key = `${link.profile}:${currentVersion}`;
    if (currentVersion && link.extension !== currentVersion && !state.updated.has(key)) {
      state.updated.add(key);
      void send(link, 'reload', {}).catch(() => undefined);
    }
  } else if (message.event === 'paused') link.paused = message.paused === true;
  else if (typeof message.tabId === 'number') for (const listener of [...(link.tabs.get(message.tabId) ?? [])]) listener(message);
}

function send<T>(link: Link, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  link.lastUsedAt = Date.now();
  return link.rpc.send<T>(method, params, signal);
}

/** The connection to use for a browser: the profile the agent used last, otherwise the newest. */
function linkFor(browser: BrowserId): Link | undefined {
  return [...state.links].filter((link) => link.browser === browser).sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.connectedAt - a.connectedAt)[0];
}

export function extensionDriver(browser: BrowserId): BrowserDriver | null {
  const link = linkFor(browser);
  if (!link) return null;
  return { browser, realInput: true, call: (method, params = {}, signal) => send(link, method, params, signal), onTab: (tabId, listener) => {
    link.tabs.set(tabId, (link.tabs.get(tabId) ?? new Set()).add(listener));
    link.rpc.socket.once('close', gone);
    function gone() { listener({ event: 'cdpGone', tabId }); }
    return () => {
      link.rpc.socket.off('close', gone);
      const left = link.tabs.get(tabId);
      left?.delete(listener);
      if (!left?.size) link.tabs.delete(tabId);
    };
  } };
}

export function linkStatus(browser: BrowserId): { connected: boolean; paused: boolean; version?: string; extension?: string; profiles: number } {
  const link = linkFor(browser);
  const profiles = new Set([...state.links].filter((item) => item.browser === browser).map((item) => item.profile)).size;
  return { connected: Boolean(link), paused: link?.paused ?? false, version: link?.version || undefined, extension: link?.extension || undefined, profiles };
}

/** The person disconnected a browser: its links close now, and `allowed` below turns away the ones it tries again. */
export function dropLinks(browser: BrowserId): void {
  for (const link of state.links) if (link.browser === browser) link.rpc.socket.destroy();
}

/** The run ended: every browser drops its "is being controlled" bar. */
export async function restBrowsers(): Promise<void> {
  await Promise.all([...state.links].map((link) => send(link, 'rest', {}).catch(() => undefined)));
}

export const notConnected = (browser: BrowserId) => new BrowserError('notConnected', `${nameOf(browser)} is not connected to Codoptic. The person can connect it in Settings, Browsers. If it is set up already, it may only need to be opened.`);

/** Test hook. */
export async function stopBridge(): Promise<void> {
  for (const link of state.links) link.rpc.socket.destroy();
  state.links.clear();
  state.updated.clear();
  clearTimeout(state.retry);
  const server = state.server;
  state.server = null;
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
}
