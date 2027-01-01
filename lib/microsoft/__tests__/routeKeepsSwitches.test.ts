/**
 * A route check, as Google's (lib/google/__tests__/routeKeepsSwitches.test.ts): changing one app's switch, or Tic's or Code's, changes only
 * what was asked, and disconnecting turns Microsoft off for both while keeping the app switches. The Keychain and Microsoft are replaced.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ microsoft: undefined as Record<string, unknown> | undefined }));

vi.mock('@/lib/code-space/runtime/mcp/keychain', () => ({ SecretKeychain: { available: () => true } }));
vi.mock('@/lib/tic/store', () => ({ firstTic: async () => ({ id: 'tic-test' }) }));
vi.mock('@/lib/tic/settings', () => ({
  readSettings: async () => ({ microsoft: state.microsoft }),
  saveSettings: async (_id: string, patch: { microsoft?: Record<string, unknown> }) => {
    state.microsoft = patch.microsoft;
    return { microsoft: state.microsoft };
  },
}));
vi.mock('@/lib/microsoft/signIn', () => ({
  disconnectMicrosoft: async () => undefined,
  microsoftStatus: async () => ({ configured: true, connected: false }),
  saveMicrosoftClient: async () => undefined,
  startMicrosoftConnect: async () => ({ url: 'https://example.com/consent' }),
}));

import { POST } from '../../../app/api/tic/microsoft/route';

const post = (body: unknown) => POST(new Request('http://127.0.0.1/api/tic/microsoft', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
const ALL_OFF = { mail: false, calendar: false, teams: false, channels: false, files: false };

beforeEach(() => {
  state.microsoft = { on: true, code: true, apps: { mail: true, calendar: true, teams: false, channels: false, files: false } };
});

describe('one switch changes only what was asked', () => {
  it('changing one app keeps Code’s switch and the other apps', async () => {
    const res = await post({ do: 'apps', apps: { ...ALL_OFF, mail: true, calendar: false } });
    expect(res.status).toBe(200);
    expect(state.microsoft).toEqual({ on: true, code: true, apps: { ...ALL_OFF, mail: true, calendar: false } });
  });

  it('changing only Tic’s switch keeps Code’s switch and the app switches', async () => {
    const res = await post({ do: 'use', tic: false });
    expect(res.status).toBe(200);
    expect(state.microsoft).toEqual({ on: false, code: true, apps: { mail: true, calendar: true, teams: false, channels: false, files: false } });
  });

  it('changing only Code’s switch keeps Tic’s switch and the app switches', async () => {
    const res = await post({ do: 'use', code: false });
    expect(res.status).toBe(200);
    expect(state.microsoft).toEqual({ on: true, code: false, apps: { mail: true, calendar: true, teams: false, channels: false, files: false } });
  });

  it('disconnecting turns Microsoft off for both Tic and Code and keeps the app switches', async () => {
    const res = await post({ do: 'disconnect' });
    expect(res.status).toBe(200);
    expect(state.microsoft).toEqual({ on: false, code: false, apps: { mail: true, calendar: true, teams: false, channels: false, files: false } });
  });

  it('a switch name that is not an app is refused', async () => {
    const res = await post({ do: 'apps', apps: { ...ALL_OFF, sharepoint: true } });
    expect(res.status).toBe(400);
  });
});
