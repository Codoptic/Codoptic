import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { restore, turnOff, turnOn } from '../notify';

const KEY = 'AQID';
const subscription = { options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer }, toJSON: () => ({ endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: vi.fn(async () => true) };
const pushManager = { getSubscription: vi.fn(async (): Promise<unknown> => null), subscribe: vi.fn(async () => subscription) };
const sent = vi.fn(async (_url: string, init: { body: string }) => Response.json({ on: JSON.parse(init.body).subscription !== null }));
const permission = { permission: 'default', requestPermission: vi.fn(async () => 'granted') };

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  permission.permission = 'default';
  vi.stubGlobal('fetch', sent);
  vi.stubGlobal('Notification', permission);
  vi.stubGlobal('PushManager', class {});
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager }), getRegistration: async () => ({ pushManager }) } });
});
afterEach(() => vi.unstubAllGlobals());

describe('notifications on the phone', () => {
  // 26 Dec 2026: the owner's phone said they were on and the Mac had no address. Safari drops a request that is not made on the tap.
  it('asks for permission before anything else', () => {
    void turnOn(KEY);
    expect(permission.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('registers again when the phone allows them and the Mac lost the address', async () => {
    const state = { key: KEY, on: false, name: 'Phone' };
    expect(await restore(state)).toBe(false);
    permission.permission = 'granted';
    expect(await restore(state)).toBe(true);
    await turnOff();
    sent.mockClear();
    expect(await restore(state)).toBe(false);
    expect(sent).not.toHaveBeenCalled();
  });

  it('replaces an address made for another key', async () => {
    pushManager.getSubscription.mockResolvedValueOnce(subscription);
    await turnOn('CQkJ');
    expect(subscription.unsubscribe).toHaveBeenCalled();
    expect(pushManager.subscribe).toHaveBeenCalled();
  });
});
