/**
 * C2 (switches part): 200 seeded random mixes of the Google switch actions, in any order. Fixed seeds, so a failure can be replayed.
 * Each action must change only the part it names (A9 and B2): an app switch keeps Tic's and Code's switches; Tic's and Code's switches
 * keep each other and the apps; Disconnect turns both off and keeps the apps; Connect turns Tic on and keeps the rest.
 * Google and the Keychain are replaced; nothing real is read or sent.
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

const APP_KEYS = ['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'files'] as const;

/** A small seeded generator (mulberry32): the same seed gives the same mix. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const post = (body: unknown) => POST(new Request('http://127.0.0.1/api/tic/google', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

type Google = { on: boolean; code: boolean; apps: Record<string, boolean> };
const snapshot = (): Google => JSON.parse(JSON.stringify(state.google)) as Google;

beforeEach(() => {
  state.google = { on: true, code: false, apps: { gmail: true, calendar: true, drive: true } };
});

describe('seeded mixes of Google switch actions (C2, switches)', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    it(`mix ${seed}: each action changes only the part it names`, async () => {
      const next = rng(seed * 7919);
      for (let step = 0; step < 12; step += 1) {
        const before = snapshot();
        const pick = Math.floor(next() * 5);
        if (pick === 0) {
          const app = APP_KEYS[Math.floor(next() * APP_KEYS.length)]!;
          const on = next() < 0.5;
          const apps = Object.fromEntries(APP_KEYS.map((key) => [key, key === app ? on : before.apps[key] === true]));
          const res = await post({ do: 'apps', apps });
          expect(res.status).toBe(200);
          expect(state.google).toEqual({ ...before, apps });
        } else if (pick === 1) {
          const tic = next() < 0.5;
          const res = await post({ do: 'use', tic });
          expect(res.status).toBe(200);
          expect(state.google).toEqual({ ...before, on: tic });
        } else if (pick === 2) {
          const code = next() < 0.5;
          const res = await post({ do: 'use', code });
          expect(res.status).toBe(200);
          expect(state.google).toEqual({ ...before, code });
        } else if (pick === 3) {
          const res = await post({ do: 'connect' });
          expect(res.status).toBe(200);
          expect(state.google).toEqual({ ...before, on: true });
        } else {
          const res = await post({ do: 'disconnect' });
          expect(res.status).toBe(200);
          expect(state.google).toEqual({ ...before, on: false, code: false });
        }
        // Nothing secret is written into the settings.
        expect(JSON.stringify(state.google)).not.toMatch(/token|secret|GOCSPX/i);
      }
    });
  }
});
