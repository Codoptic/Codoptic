import { describe, expect, it, vi } from 'vitest';

const sent = vi.hoisted(() => [] as string[]);

vi.mock('web-push', () => ({
  generateVAPIDKeys: () => ({ publicKey: 'pub', privateKey: 'priv' }),
  sendNotification: async (_subscription: unknown, payload: string) => void sent.push(payload),
}));
vi.mock('@/lib/alerts/service', () => ({ composeAlert: async () => ({ message: {} }) }));
vi.mock('../store', () => ({
  ALL_ALERTS: {},
  PushSubscriptionSchema: { safeParse: () => ({ success: false }) },
  readRemote: async () => ({ enabled: true, phones: [{ id: 'phone', push: { endpoint: 'https://fcm.googleapis.com/send/x', keys: { p256dh: 'a', auth: 'b' } } }] }),
  readRemoteSecrets: async () => ({ vapidPublic: 'pub', vapidPrivate: 'priv', url: 'https://codoptic.test' }),
  updateRemote: async () => undefined,
  updateRemoteSecrets: async () => ({}),
}));

const { pushToPhones } = await import('../push');

async function bodyOf(body: string): Promise<string> {
  sent.length = 0;
  await pushToPhones({ title: 'Done', body, path: '/phone', tag: 'run:1' });
  return (JSON.parse(sent[0]!) as { body: string }).body;
}

describe('push body', () => {
  it('cuts a long body at a word boundary with an ellipsis', async () => {
    const body = await bodyOf('word '.repeat(200));
    expect(body.length).toBeLessThanOrEqual(600);
    expect(body.endsWith('word…')).toBe(true);
  });

  it('redacts a secret before the body is cut, so none of it survives the cut', async () => {
    const body = await bodyOf(`${'a '.repeat(295)}key sk-abcdefghijklmnopqrstuvwx end`);
    expect(body).not.toContain('abcdefgh');
  });
});
