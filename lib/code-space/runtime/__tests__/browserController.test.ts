import { describe, expect, it, vi } from 'vitest';

const close = vi.fn(async () => undefined);
const goto = vi.fn();
let routeHandler: (route: { request: () => unknown; continue: () => unknown; abort: (reason: string) => unknown }) => Promise<unknown>;
// The address the page is at now: a local page by default, changed by a test to a public one.
let pageUrl = 'http://localhost:3000/';
vi.mock('@playwright/test', () => ({
  chromium: {
    launch: async () => ({ close, newPage: async () => ({ on: () => undefined, url: () => pageUrl, goto, route: async (_p: string, h: unknown) => { routeHandler = h as typeof routeHandler; } }) }),
  },
}));

import { BrowserController } from '../browserController';

describe('BrowserController.open', () => {
  it('closes the browser and forgets the session when navigation fails', async () => {
    goto.mockRejectedValueOnce(new Error('net::ERR_CONNECTION_REFUSED'));
    const controller = new BrowserController();
    await expect(controller.open({ root: '/tmp', runId: 'r1', url: 'http://localhost:1/' })).rejects.toThrow(/ERR_CONNECTION_REFUSED/);
    expect(close).toHaveBeenCalledTimes(1);
    expect((controller as unknown as { sessions: Map<string, unknown> }).sessions.size).toBe(0);
  });

  it('aborts requests to file: and metadata addresses (also after a redirect) and lets normal pages through', async () => {
    goto.mockResolvedValueOnce(undefined);
    const controller = new BrowserController();
    // snapshot() is not under test; stub it so open() resolves.
    (controller as unknown as { snapshot: () => Promise<unknown> }).snapshot = async () => ({});
    await controller.open({ root: '/tmp', runId: 'r2', url: 'http://localhost:3000/' });
    const decide = async (url: string, from?: string) => {
      const route = { request: () => ({ url: () => url, redirectedFrom: () => (from ? { url: () => from, redirectedFrom: () => null } : null) }), continue: vi.fn(), abort: vi.fn() };
      await routeHandler(route);
      return route.abort.mock.calls.length ? 'abort' : 'continue';
    };
    expect(await decide('http://localhost:3000/app.js')).toBe('continue');
    expect(await decide('https://example.com/')).toBe('continue');
    expect(await decide('data:text/plain,hi')).toBe('continue');
    expect(await decide('file:///etc/passwd')).toBe('abort');
    expect(await decide('http://169.254.169.254/latest/meta-data/')).toBe('abort');
  });

  it('lets the agent reach localhost and the home network from its own local page', async () => {
    goto.mockResolvedValueOnce(undefined);
    pageUrl = 'http://localhost:3000/';
    const controller = new BrowserController();
    (controller as unknown as { snapshot: () => Promise<unknown> }).snapshot = async () => ({});
    await controller.open({ root: '/tmp', runId: 'r3', url: 'http://localhost:3000/' });
    const decide = async (url: string) => {
      const route = { request: () => ({ url: () => url, redirectedFrom: () => null }), continue: vi.fn(), abort: vi.fn() };
      await routeHandler(route);
      return route.abort.mock.calls.length ? 'abort' : 'continue';
    };
    expect(await decide('http://192.168.1.1/')).toBe('continue');
    expect(await decide('http://localhost:5432/')).toBe('continue');
  });

  it('refuses a link, subresource or redirect from a public page to a local or private address', async () => {
    goto.mockResolvedValueOnce(undefined);
    const controller = new BrowserController();
    (controller as unknown as { snapshot: () => Promise<unknown> }).snapshot = async () => ({});
    pageUrl = 'https://93.184.216.34/';
    await controller.open({ root: '/tmp', runId: 'r4', url: 'https://93.184.216.34/' });
    const decide = async (url: string, from?: string) => {
      const route = { request: () => ({ url: () => url, redirectedFrom: () => (from ? { url: () => from, redirectedFrom: () => null } : null) }), continue: vi.fn(), abort: vi.fn() };
      await routeHandler(route);
      return route.abort.mock.calls.length ? 'abort' : 'continue';
    };
    expect(await decide('http://192.168.1.1/')).toBe('abort');
    expect(await decide('http://127.0.0.1:11434/api/tags')).toBe('abort');
    expect(await decide('http://localhost:5432/')).toBe('abort');
    expect(await decide('http://10.0.0.5/admin')).toBe('abort');
    // A public page may still load other public addresses.
    expect(await decide('https://1.1.1.1/')).toBe('continue');
    // The page has not loaded yet, but the request began at a public address and redirected to a private one.
    pageUrl = 'about:blank';
    expect(await decide('http://10.0.0.5/', 'https://93.184.216.34/start')).toBe('abort');
    pageUrl = 'http://localhost:3000/';
  });

  it('lets a sign-in elsewhere come back to the app the agent opened, and to nothing else here', async () => {
    goto.mockResolvedValueOnce(undefined);
    const controller = new BrowserController();
    (controller as unknown as { snapshot: () => Promise<unknown> }).snapshot = async () => ({});
    await controller.open({ root: '/tmp', runId: 'r5', url: 'http://localhost:3000/login' });
    pageUrl = 'https://93.184.216.34/authorise';
    const decide = async (url: string) => {
      const route = { request: () => ({ url: () => url, redirectedFrom: () => null }), continue: vi.fn(), abort: vi.fn() };
      await routeHandler(route);
      return route.abort.mock.calls.length ? 'abort' : 'continue';
    };
    expect(await decide('http://localhost:3000/callback?code=1')).toBe('continue');
    expect(await decide('http://localhost:5432/')).toBe('abort');
    pageUrl = 'http://localhost:3000/';
  });
});
