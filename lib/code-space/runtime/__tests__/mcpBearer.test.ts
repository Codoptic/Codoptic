import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TokenStore } from '../mcp/oauth';
import { addUserServer, moveLiteralHeaders } from '../mcp/userServers';
import { resolveSecretHeaders } from '../mcp/secretRefs';

// A typed bearer token is stored as a secret; the list keeps only a reference. Plain ones already in the list are moved on first use.

let dir: string;
let list: string;
let secretsFile: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-bearer-'));
  list = path.join(dir, 'mcp.json');
  secretsFile = path.join(dir, 'secrets.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('a typed bearer token', () => {
  it('is kept as a secret and the list holds only a reference', async () => {
    const store = new TokenStore(secretsFile);
    await addUserServer(list, { name: 'docs', url: 'https://docs.example.test/mcp', token: 'tok-SECRET-value' }, store);
    const text = await readFile(list, 'utf8');
    expect(text).not.toContain('tok-SECRET-value');
    expect(text).toContain('Bearer {secret:docs}');
    const filled = await resolveSecretHeaders({ Authorization: 'Bearer {secret:docs}' }, store);
    expect(filled).toEqual({ ok: true, headers: { Authorization: 'Bearer tok-SECRET-value' } });
  });

  it('is refused for a local server, with no store', async () => {
    await expect(addUserServer(list, { name: 'tool', command: 'node', token: 'x' }, new TokenStore(secretsFile))).rejects.toMatchObject({ code: 'mcp_token_refused' });
  });
});

describe('plain credentials already in the list', () => {
  it('are moved behind a reference, and the list no longer holds the value', async () => {
    await writeFile(list, JSON.stringify({ mcpServers: { docs: { url: 'https://docs.example.test/mcp', headers: { Authorization: 'Bearer plain-abc', 'X-Custom-Header': 'CustomValue' } } } }));
    const store = new TokenStore(secretsFile);
    expect(await moveLiteralHeaders(list, store)).toBe(1);
    const text = await readFile(list, 'utf8');
    expect(text).not.toContain('plain-abc');
    expect(text).toContain('X-Custom-Header');
    expect(await resolveSecretHeaders({ Authorization: 'Bearer {secret:docs-authorization}' }, store)).toMatchObject({ ok: true });
  });

  it('when the store does not read back, the list is left as it was', async () => {
    const original = JSON.stringify({ mcpServers: { docs: { url: 'https://docs.example.test/mcp', headers: { Authorization: 'Bearer keep-me' } } } });
    await writeFile(list, original);
    const brokenStore = { update: async () => undefined, read: async () => ({}) } as unknown as TokenStore;
    await expect(moveLiteralHeaders(list, brokenStore)).rejects.toMatchObject({ code: 'mcp_secret_failed' });
    expect(await readFile(list, 'utf8')).toBe(original);
  });
});

describe('a missing secret', () => {
  it('fails the server, naming the secret and never a value', async () => {
    const result = await resolveSecretHeaders({ Authorization: 'Bearer {secret:gone}' }, new TokenStore(secretsFile));
    expect(result).toMatchObject({ ok: false, code: 'mcp_secret_missing' });
    expect(JSON.stringify(result)).toContain('gone');
  });
});
