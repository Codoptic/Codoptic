import { describe, expect, it, vi } from 'vitest';

const close = vi.fn(async () => undefined);
const goto = vi.fn();
vi.mock('@playwright/test', () => ({
  chromium: {
    launch: async () => ({ close, newPage: async () => ({ on: () => undefined, goto }) }),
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
});
