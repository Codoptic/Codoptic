// @vitest-environment node
/**
 * /api/code-space/point with real Request objects: start, poll (take), picks and stop, through the route handler, and the
 * refusals a caller without the approval cookie or from another origin gets through the proxy, as the neighbouring routes do.
 * The browser is a fake driver; nothing real is opened.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/browser-bridge/session', () => ({ pickDriver: vi.fn() }));
vi.mock('@/lib/browser-bridge/bridge', () => ({ linkStatus: vi.fn(() => ({ connected: true, paused: false, extension: '1.6.0', profiles: 1 })) }));

import { linkStatus } from '@/lib/browser-bridge/bridge';
import { pickDriver } from '@/lib/browser-bridge/session';
import { proxy } from '../../../../../../proxy';
import { APPROVAL_COOKIE, getApprovalNonce } from '@/lib/security/approvalAuthority';
import { API_TOKEN_HEADER, getApiToken } from '@/lib/security/apiToken';
import { rememberPreview, forgetPreview } from '@/lib/code-space/pointing/preview';
import { POST } from '../route';

const PINNED = 'pinned-point-route-token';
let dir: string;
let savedToken: string | undefined;
let savedFile: string | undefined;
let listener: (message: Record<string, unknown>) => void = () => undefined;
let calls: Array<[string, Record<string, unknown>]> = [];
const TAB = { tabId: 7, url: 'http://localhost:5173/settings?x=1', title: 'Preview' };

beforeAll(() => {
  savedToken = process.env.CODOPTIC_API_TOKEN;
  savedFile = process.env.CODOPTIC_API_TOKEN_FILE;
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-point-route-'));
  process.env.CODOPTIC_API_TOKEN = PINNED;
  process.env.CODOPTIC_API_TOKEN_FILE = path.join(dir, 'api-token');
});
afterAll(() => {
  if (savedToken === undefined) delete process.env.CODOPTIC_API_TOKEN; else process.env.CODOPTIC_API_TOKEN = savedToken;
  if (savedFile === undefined) delete process.env.CODOPTIC_API_TOKEN_FILE; else process.env.CODOPTIC_API_TOKEN_FILE = savedFile;
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  calls = [];
  listener = () => undefined;
  vi.mocked(linkStatus).mockImplementation(() => ({ connected: true, paused: false, extension: '1.6.0', profiles: 1 }));
  vi.mocked(pickDriver).mockImplementation(() => ({
    browser: 'chrome', realInput: true,
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push([method, params]);
      if (method === 'tabs') return [TAB];
      if (method === 'open') return { tabId: 21, url: String(params.url), title: 'App' };
      return { ok: true };
    },
    onTab: (_tabId: number, fn: (message: Record<string, unknown>) => void) => { listener = fn; return () => undefined; },
  }) as never);
});

const URL_POINT = 'http://localhost:3000/api/code-space/point';
const PICK = {
  kind: 'pick', note: 'make this bigger', tag: 'button', role: 'button', name: 'Save', text: 'Save', selector: '#save', selectorKind: 'id',
  box: { x: 20, y: 30, width: 120, height: 40 }, styles: { color: 'red' }, url: 'http://localhost:5173/settings?t=1', title: 'Settings', source: null, picture: null,
};

/** A real Request as the browser sends it: same origin, approval cookie and token. */
function post(body: unknown, extra: Record<string, string> = {}): Request {
  return new Request(URL_POINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extra },
    body: JSON.stringify(body),
  });
}

/** The same request as the proxy sees it, with the Host header a server always sends. */
function proxied(body: unknown, headers: Record<string, string>): NextRequest {
  const req = new NextRequest(URL_POINT, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  Object.defineProperty(req, 'headers', { value: new Headers({ host: 'localhost:3000', 'sec-fetch-site': 'same-origin', ...headers }) });
  return req;
}

const signedIn = () => ({ cookie: `${APPROVAL_COOKIE}=${getApprovalNonce()}; codoptic_session=${getApiToken()}`, [API_TOKEN_HEADER]: getApiToken() });

describe('/api/code-space/point handlers', () => {
  it('lists the shared tabs with the local preview first', async () => {
    const res = await POST(post({ do: 'tabs' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', tabs: [{ tabId: 7, host: 'localhost:5173', title: 'Preview', local: true }] });
  });

  it('starts on a shared tab, takes the picks by cursor, and stops', async () => {
    const started = await POST(post({ do: 'start', tabId: 7 }));
    expect(await started.json()).toEqual({ ok: true });
    expect(calls).toContainEqual(['point', { tabId: 7, on: true }]);

    listener({ event: 'point', tabId: 7, pick: { ...PICK } });
    const polled = await (await POST(post({ do: 'take', cursor: 0 }))).json() as { picks: Array<{ note: string }>; next: number; active: boolean };
    expect(polled.picks.map((p) => p.note)).toEqual(['make this bigger']);
    expect(polled.active).toBe(true);
    const again = await (await POST(post({ do: 'take', cursor: polled.next }))).json() as { picks: unknown[] };
    expect(again.picks).toEqual([]);

    expect(await (await POST(post({ do: 'stop' }))).json()).toEqual({ ok: true });
    expect(calls).toContainEqual(['point', { tabId: 7, on: false }]);
    expect(await (await POST(post({ do: 'take', cursor: 0 }))).json()).toMatchObject({ picks: [], active: false });
  });

  it('says where the app is, and opens it in a tab Codoptic may use', async () => {
    forgetPreview();
    expect(await (await POST(post({ do: 'preview' }))).json()).toEqual({ origin: null });
    expect(await (await POST(post({ do: 'open' }))).json()).toEqual({ error: expect.stringMatching(/does not know the app/) });
    rememberPreview('http://localhost:4321');
    expect(await (await POST(post({ do: 'preview' }))).json()).toEqual({ origin: 'http://localhost:4321' });
    expect(await (await POST(post({ do: 'open' }))).json()).toEqual({ ok: true, tabId: 21, host: 'localhost:4321' });
    expect(calls).toContainEqual(['open', { url: 'http://localhost:4321' }]);
    forgetPreview();
  });

  it('refuses a tab that is not shared, and a body it does not know', async () => {
    expect(await (await POST(post({ do: 'start', tabId: 99 }))).json()).toEqual({ error: expect.stringMatching(/no longer shared/) });
    expect((await POST(post({ do: 'start' }))).status).toBe(400);
    expect((await POST(post({ do: 'take', cursor: -1 }))).status).toBe(400);
    expect((await POST(post({ do: 'delete' }))).status).toBe(400);
    expect((await POST(new Request(URL_POINT, { method: 'POST', body: 'not json' }))).status).toBe(400);
  });
});

describe('/api/code-space/point through the proxy', () => {
  it('lets the page through with the approval cookie and the token, same origin', () => {
    const res = proxy(proxied({ do: 'tabs' }, signedIn()));
    expect(res.status).toBe(200);
  });

  it('refuses a caller without the approval cookie, as the other decisions are refused', async () => {
    const res = proxy(proxied({ do: 'start', tabId: 7 }, { [API_TOKEN_HEADER]: getApiToken() }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'approval_refused' } });
  });

  it('refuses a caller without the token', () => {
    expect(proxy(proxied({ do: 'stop' }, { cookie: `${APPROVAL_COOKIE}=${getApprovalNonce()}` })).status).toBe(401);
  });

  it('refuses a caller from another origin, and one that is cross-site', () => {
    const other = proxy(proxied({ do: 'take', cursor: 0 }, { ...signedIn(), origin: 'http://evil.example' }));
    expect(other.status).toBe(403);
    const cross = proxy(proxied({ do: 'take', cursor: 0 }, { ...signedIn(), 'sec-fetch-site': 'cross-site' }));
    expect(cross.status).toBe(403);
  });
});
