/**
 * A9: changing one app's switch, or turning Google off, changes only what was asked. Code's switch (`code`) and the other apps stay.
 * The route is called with in-memory settings; the Keychain and Google are replaced, so nothing real is read or sent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ google: undefined as Record<string, unknown> | undefined }));

vi.mock('@/lib/code-space/runtime/mcp/keychain', () => ({ SecretKeychain: { available: () => true } }));
vi.mock('@/lib/tic/store', () => ({ firstTic: async () => ({ id: 'tic-test' }) }));
vi.mock('@/lib/tic/settings', () => ({
  readSettings: async () => ({ google: state.google }),
  saveSettings: async (_id: string, patch: { google?: Record<string, unknown> }) => {
    state.google = patch.google;
    return { google: state.google };
  },
}));
vi.mock('@/lib/tic/connectors/google', () => ({
  disconnectGoogle: async () => ({ revoked: true }),
  googleStatus: async () => ({}),
  GoogleError: class extends Error {},
  saveGoogleClient: async () => undefined,
  startGoogleConnect: async () => ({ url: 'https://example.com/consent' }),
}));

import { POST } from '../../../app/api/tic/google/route';

const post = (body: unknown) => POST(new Request('http://127.0.0.1/api/tic/google', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

beforeEach(() => {
  state.google = { on: true, code: true, apps: { gmail: true, calendar: true, drive: false } };
});

describe('one switch changes only what was asked', () => {
  it('changing one app keeps Code’s switch and the other apps', async () => {
    const res = await post({ do: 'apps', apps: { gmail: true, calendar: false, drive: false, docs: false, sheets: false, slides: false, files: false } });
    expect(res.status).toBe(200);
    expect(state.google).toEqual({ on: true, code: true, apps: { gmail: true, calendar: false, drive: false, docs: false, sheets: false, slides: false, files: false } });
  });

  it('changing only Tic’s switch keeps Code’s switch and the app switches', async () => {
    const res = await post({ do: 'use', tic: false });
    expect(res.status).toBe(200);
    expect(state.google).toEqual({ on: false, code: true, apps: { gmail: true, calendar: true, drive: false } });
  });

  it('changing only Code’s switch keeps Tic’s switch and the app switches', async () => {
    const res = await post({ do: 'use', code: false });
    expect(res.status).toBe(200);
    expect(state.google).toEqual({ on: true, code: false, apps: { gmail: true, calendar: true, drive: false } });
  });

  // Coordinator's decision B2: Disconnect turns Google off for both Tic and Code, and keeps the app switches.
  it('disconnecting turns Google off for both Tic and Code and keeps the app switches', async () => {
    const res = await post({ do: 'disconnect' });
    expect(res.status).toBe(200);
    expect(state.google).toEqual({ on: false, code: false, apps: { gmail: true, calendar: true, drive: false } });
  });
});
