// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET, POST } from '@/app/api/plugins/route';
import { GET as PHONE_GET } from '@/app/api/phone/plugins/route';
import { PluginActionSchema } from '../actionSchema';
import { phoneGetAllowed } from '@/lib/remote/gateway';
import { requiresApprovalAuthority, requiresApprovalNonce } from '@/lib/security/approvalAuthority';

// The Plugins routes, with every file in a temporary home folder: the person's own list is never read or written here.

const saved = { home: process.env.HOME, state: process.env.CODOPTIC_STATE_DIR, trust: process.env.CODOPTIC_TRUST_FILE, tokens: process.env.CODOPTIC_MCP_TOKEN_STORE };
let home: string;
const SECRET = 'sk-test-ROUTE-0123456789abcdef';

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'plugins-route-'));
  process.env.HOME = home;
  process.env.CODOPTIC_STATE_DIR = path.join(home, 'state');
  process.env.CODOPTIC_TRUST_FILE = path.join(home, 'trust.json');
  process.env.CODOPTIC_MCP_TOKEN_STORE = path.join(home, 'tokens.json');
});

afterEach(async () => {
  for (const [key, value] of [['HOME', saved.home], ['CODOPTIC_STATE_DIR', saved.state], ['CODOPTIC_TRUST_FILE', saved.trust], ['CODOPTIC_MCP_TOKEN_STORE', saved.tokens]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(home, { recursive: true, force: true });
});

function post(body: unknown): Request {
  return new Request('http://localhost/api/plugins', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

describe('the Plugins API', () => {
  it('shows an empty view on a fresh list', async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { connected: unknown[]; catalogue: unknown[] };
    expect(body.connected).toEqual([]);
    expect(body.catalogue.length).toBeGreaterThan(0);
  });

  it('refuses an unknown field or action', async () => {
    expect((await POST(post({ do: 'connect', id: 'exa', extra: true }))).status).toBe(400);
    expect((await POST(post({ do: 'run-anything', id: 'exa' }))).status).toBe(400);
    expect((await POST(post({ do: 'permission', id: 'exa', tool: 'x', permission: 'allow-everything' }))).status).toBe(400);
  });

  it('answers a check of an app that is not in the list with one plain line', async () => {
    const response = await POST(post({ do: 'check', id: 'nobody' }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, says: 'That app is not in your list.' });
  });

  it('never echoes a key back, and keeps it out of the view', async () => {
    const response = await POST(post({ do: 'add', name: 'Keyed', url: 'http://127.0.0.1:1/mcp', key: SECRET }));
    const text = await response.text();
    expect(text).not.toContain(SECRET);
    const view = await (await GET()).text();
    expect(view).not.toContain(SECRET);
  });

  it('refuses a body that is too large', async () => {
    const big = JSON.stringify({ do: 'add', name: 'x'.repeat(70_000) });
    const response = await POST(new Request('http://localhost/api/plugins', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big }));
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe('the approval and phone rules for the Plugins route', () => {
  it('needs the approval cookie for every write, and names the route', () => {
    expect(requiresApprovalAuthority('/api/plugins')).toBe(true);
    expect(requiresApprovalNonce('POST', '/api/plugins')).toBe(true);
    expect(requiresApprovalNonce('DELETE', '/api/plugins')).toBe(true);
  });

  it('lets the phone read the list, and nothing else on it', async () => {
    expect(phoneGetAllowed('/api/phone/plugins')).toBe(true);
    expect(phoneGetAllowed('/api/phone/plugins/connect')).toBe(false);
    const response = await PHONE_GET(new Request('http://localhost/api/phone/plugins'));
    expect(response.status).not.toBe(200);
  });

  it('checks the action schema on its own', () => {
    expect(PluginActionSchema.safeParse({ do: 'turn', id: 'docs', on: true }).success).toBe(true);
    expect(PluginActionSchema.safeParse({ do: 'turn', id: 'Docs', on: true }).success).toBe(false);
    expect(PluginActionSchema.safeParse({ do: 'connect', id: 'exa', key: 'x'.repeat(5000) }).success).toBe(false);
  });
});
