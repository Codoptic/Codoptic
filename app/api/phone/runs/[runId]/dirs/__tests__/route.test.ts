// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ phone: true, saved: null as string[] | null }));
vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/remote/inbox', () => ({ isLive: () => true }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({
  readRunRecord: async (id: string) => (id === 'run-1' ? { sessionId: 's', projectRoot: '/work/shop' } : null),
}));
vi.mock('@/lib/code-space/runtime/extraDirs', () => ({
  MAX_EXTRA_DIRS: 8,
  acceptExtraDir: async (_root: string, path: string) => (path === '/tmp/other' ? { ok: true, path } : { ok: false, reason: 'That folder is not there.' }),
  mergeExtraDirs: (current: string[], extra: string[]) => [...new Set([...current, ...extra])],
}));
vi.mock('@/lib/code-space/runtime/sessionExtraDirs', () => ({
  loadExtraDirs: async () => [],
  saveExtraDirs: async (_session: string, _root: string, dirs: string[]) => { state.saved = dirs; },
}));

import { POST } from '../route';

beforeEach(() => {
  state.phone = true;
  state.saved = null;
});

const post = (runId: string, body: unknown) => POST(new Request(`http://phone/api/phone/runs/${runId}/dirs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ runId }) });

describe('phone add-dir', () => {
  it('adds a folder for the run, and refuses a stranger or a missing run', async () => {
    const added = await post('run-1', { path: '/tmp/other' });
    expect(added.status).toBe(200);
    expect(state.saved).toEqual(['/tmp/other']);

    state.phone = false;
    expect((await post('run-1', { path: '/tmp/other' })).status).toBe(403);

    state.phone = true;
    expect((await post('gone', { path: '/tmp/other' })).status).toBe(404);
  });
});
