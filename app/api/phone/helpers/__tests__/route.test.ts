// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ phone: true, saved: null as unknown }));
vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/remote/actions', () => ({
  projectOf: async (id: string) => (id === 'proj-1' ? { id, name: 'shop', root: '/work/shop' } : null),
}));
vi.mock('@/lib/code-space/runtime/instructionLoader', () => ({
  currentWorkspaceTrust: async () => true,
}));
vi.mock('@/lib/code-space/runtime/customAgents', () => ({
  userAgentsRoot: () => '/home/.codoptic/agents',
  agentEditable: () => true,
  resolveAgents: async () => ({ agents: [{ name: 'reviewer', origin: 'user', description: 'Reviews', tools: ['read_file'], brief: 'Be blunt.', path: '/home/.codoptic/agents/reviewer.md' }], findings: [] }),
  saveCustomAgent: async (input: unknown) => {
    state.saved = input;
    return { ok: true, path: '/home/.codoptic/agents/reviewer.md' };
  },
}));

import { GET, POST } from '../route';

beforeEach(() => {
  state.phone = true;
  state.saved = null;
});

describe('phone helpers', () => {
  it('lists helpers without a file path, saves one, and refuses a stranger', async () => {
    const listed = await GET(new Request('http://phone/api/phone/helpers?projectId=proj-1'));
    expect(listed.status).toBe(200);
    const body = await listed.json() as { agents: Array<Record<string, unknown>> };
    expect(body.agents[0]).toMatchObject({ name: 'reviewer', editable: true });
    expect(body.agents[0]).not.toHaveProperty('path');

    const saved = await POST(new Request('http://phone/api/phone/helpers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'reviewer', description: 'Reviews', brief: 'Be blunt.' }) }));
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true });

    state.phone = false;
    expect((await GET(new Request('http://phone/api/phone/helpers'))).status).toBe(403);
  });
});
