import { describe, expect, it, vi } from 'vitest';

const close = vi.fn(async () => undefined);
const goto = vi.fn();
let routeHandler: (route: { request: () => { url: () => string }; continue: () => unknown; abort: (reason: string) => unknown }) => Promise<unknown>;
vi.mock('@playwright/test', () => ({
  chromium: {
    launch: async () => ({ close, newPage: async () => ({ on: () => undefined, url: () => 'http://localhost:3000/', goto, route: async (_p: string, h: unknown) => { routeHandler = h as typeof routeHandler; } }) }),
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
    const decide = async (url: string) => {
      const route = { request: () => ({ url: () => url }), continue: vi.fn(), abort: vi.fn() };
      await routeHandler(route);
      return route.abort.mock.calls.length ? 'abort' : 'continue';
    };
    expect(await decide('http://localhost:3000/app.js')).toBe('continue');
    expect(await decide('https://example.com/')).toBe('continue');
    expect(await decide('data:text/plain,hi')).toBe('continue');
    expect(await decide('file:///etc/passwd')).toBe('abort');
    expect(await decide('http://169.254.169.254/latest/meta-data/')).toBe('abort');
  });
});
