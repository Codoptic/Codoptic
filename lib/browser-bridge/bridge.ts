import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import { processShared } from '@/lib/processShared';
import { bridgeDir, nameOf, socketPath } from './paths';
import { BROWSER_IDS, BrowserError, type BrowserDriver, type BrowserId } from './types';

/**
 * Codoptic's end of the extension link: a file socket only this user can open, so no web page and no other computer can
 * reach it. The browser starts the helper for our extension's id alone (see install.ts), and the helper connects here.
 */
interface Link {
  socket: net.Socket;
  browser: BrowserId | null;
  profile: string;
  version: string;
  extension: string;
  paused: boolean;
  connectedAt: number;
  lastUsedAt: number;
  waiting: Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>;
}

const state = processShared('browserBridge', () => ({ server: null as net.Server | null, links: new Set<Link>(), nextId: 1, updated: new Set<string>() }));
/** A page's text and pictures fit well inside this; more than it is not one of our messages. */
const MAX_LINE = 48_000_000;
const CALL_TIMEOUT_MS = 45_000;

export async function startBridge(currentVersion?: string, allowed: (browser: BrowserId) => boolean = () => true): Promise<boolean> {
  if (state.server) return true;
  if (process.platform === 'win32') return false;
  mkdirSync(bridgeDir(), { recursive: true, mode: 0o700 });
  chmodSync(bridgeDir(), 0o700);
  const file = socketPath();
  // Another Codoptic with the same folder is answering: it keeps the browsers. A file nobody answers on is left over.
  const taken = await new Promise<boolean>((resolve) => {
    const probe = net.connect(file);
    probe.on('connect', () => { probe.destroy(); resolve(true); });
    probe.on('error', () => resolve(false));
  });
  if (taken) return false;
  rmSync(file, { force: true });
  const server = net.createServer((socket) => accept(socket, allowed, currentVersion));
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(file, resolve));
  chmodSync(file, 0o600);
  server.unref();
  state.server = server;
  return true;
}

function accept(socket: net.Socket, allowed: (browser: BrowserId) => boolean, currentVersion?: string): void {
  const link: Link = { socket, browser: null, profile: '', version: '', extension: '', paused: false, connectedAt: Date.now(), lastUsedAt: 0, waiting: new Map() };
  state.links.add(link);
  socket.setEncoding('utf8');
  let pieces: string[] = [];
  let size = 0;
  socket.on('data', (chunk: string) => {
    for (;;) {
      const end = chunk.indexOf('\n');
      if (end < 0) break;
      pieces.push(chunk.slice(0, end));
      receive(link, pieces.join(''), allowed, currentVersion);
      pieces = [];
      size = 0;
      chunk = chunk.slice(end + 1);
    }
    pieces.push(chunk);
    size += chunk.length;
    if (size > MAX_LINE) socket.destroy();
  });
  const gone = () => {
    state.links.delete(link);
    for (const call of link.waiting.values()) call.reject(new BrowserError('gone', 'The browser closed or lost its connection to Codoptic.'));
    link.waiting.clear();
  };
  socket.on('close', gone);
  socket.on('error', gone);
}

function receive(link: Link, text: string, allowed: (browser: BrowserId) => boolean, currentVersion?: string): void {
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return;
  }
  if (message.event === 'hello') {
    link.browser = (BROWSER_IDS as readonly unknown[]).includes(message.browser) ? (message.browser as BrowserId) : null;
    // A browser sharing the helper file with a connected one can call too, without the person having connected it.
    if (!link.browser || !allowed(link.browser)) return void link.socket.destroy();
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
    return;
  }
  if (message.event === 'paused') {
    link.paused = message.paused === true;
    return;
  }
  const call = link.waiting.get(Number(message.id));
  if (!call) return;
  link.waiting.delete(Number(message.id));
  const error = message.error as { code?: string; message?: string } | undefined;
  if (error) call.reject(new BrowserError(String(error.code ?? 'failed'), String(error.message ?? 'The browser could not do that.')));
  else call.resolve(message.result);
}

function send<T>(link: Link, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const id = state.nextId++;
  link.lastUsedAt = Date.now();
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const stop = () => done(() => reject(new DOMException('Aborted', 'AbortError')));
    const timer = setTimeout(() => done(() => reject(new BrowserError('timeout', 'The browser did not answer in time. Read the page before repeating anything: it may have been done.'))), CALL_TIMEOUT_MS);
    const done = (finish: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      link.waiting.delete(id);
      finish();
    };
    signal?.addEventListener('abort', stop, { once: true });
    link.waiting.set(id, { resolve: (value) => done(() => resolve(value as T)), reject: (error) => done(() => reject(error)) });
    link.socket.write(`${JSON.stringify({ id, method, params })}\n`);
  });
}

/** The connection to use for a browser: the profile the agent used last, otherwise the newest. */
function linkFor(browser: BrowserId): Link | undefined {
  return [...state.links].filter((link) => link.browser === browser).sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.connectedAt - a.connectedAt)[0];
}

export function extensionDriver(browser: BrowserId): BrowserDriver | null {
  const link = linkFor(browser);
  if (!link) return null;
  return { browser, realInput: true, call: (method, params = {}, signal) => send(link, method, params, signal) };
}

export function linkStatus(browser: BrowserId): { connected: boolean; paused: boolean; version?: string; extension?: string; profiles: number } {
  const link = linkFor(browser);
  const profiles = new Set([...state.links].filter((item) => item.browser === browser).map((item) => item.profile)).size;
  return { connected: Boolean(link), paused: link?.paused ?? false, version: link?.version || undefined, extension: link?.extension || undefined, profiles };
}

/** The person disconnected a browser: its links close now, and `allowed` below turns away the ones it tries again. */
export function dropLinks(browser: BrowserId): void {
  for (const link of state.links) if (link.browser === browser) link.socket.destroy();
}

/** The run ended: every browser drops its "is being controlled" bar. */
export async function restBrowsers(): Promise<void> {
  await Promise.all([...state.links].map((link) => send(link, 'rest', {}).catch(() => undefined)));
}

export const notConnected = (browser: BrowserId) => new BrowserError('notConnected', `${nameOf(browser)} is not connected to Codoptic. The person can connect it in Settings, Browsers. If it is set up already, it may only need to be opened.`);

/** Test hook. */
export async function stopBridge(): Promise<void> {
  for (const link of state.links) link.socket.destroy();
  state.links.clear();
  state.updated.clear();
  const server = state.server;
  state.server = null;
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
}
