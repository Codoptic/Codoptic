/**
 * A remote server that needs a token (item 5 of the closing list): it stays on the list as "Needs a token" and is not
 * usable; a token typed in the app is stored, the changed definition is approved and checked in that same action; and a
 * secret inside a command, an argument or an address is refused. Fake approval and check only; nothing is reached.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectServerTools, type ConnectDeps } from '../tools/connectServer';
import { saveConnectionToken, secretInValue, TOKEN_REFUSAL } from '../connectors/remoteServer';
import { listConnections } from '../connectors/connections';
import { TokenStore } from '@/lib/code-space/runtime/mcp/oauth';
import { readMcpConfigFile } from '@/lib/code-space/runtime/mcp/configFile';
import { mcpServerFingerprint } from '@/lib/code-space/runtime/mcpApproval';
import type { ToolContext } from '../tool';

const SECRET = 'tkn-EXAMPLE-0000-not-real';
const ctx = { ticId: 't', via: 'chat' } as unknown as ToolContext;

describe('a remote server that needs a token', () => {
  let dir = '';
  let file = '';
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'agent-token-'));
    file = path.join(dir, 'mcp.json');
    await writeFile(file, JSON.stringify({ mcpServers: {} }));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const deps = (over: Partial<ConnectDeps> = {}): ConnectDeps => ({ file, root: dir, approve: async () => true, check: async () => [], ...over });
  const connect = (d: ConnectDeps) => connectServerTools(d).find((tool) => tool.spec.name === 'connect_server')!;

  it('stays on the list as “Needs a token”, not usable, and is not taken off', async () => {
    const outcome = await connect(deps()).run({ name: 'needs-token', url: 'https://needs.example.com/mcp' }, ctx);
    expect(outcome.text).toContain('Needs a token');
    expect(outcome.text).not.toContain('taken off the list');
    const read = await readMcpConfigFile(file, 'user');
    expect(read.ok && read.servers.find((item) => item.name === 'needs-token')?.disabled).toBe(true);
    const view = (await listConnections(file)).find((item) => item.name === 'needs-token');
    expect(view).toMatchObject({ hasToken: false, needsToken: true });
  });

  it('a token typed in the app is stored, the changed definition is approved and checked in that same save, and the server becomes usable', async () => {
    const store = new TokenStore(path.join(dir, 'tokens.json'));
    const before = (await readMcpConfigFile(file, 'user'));
    const oldFingerprint = mcpServerFingerprint(before.ok ? before.servers.find((item) => item.name === 'needs-token')! : (undefined as never));
    const approved: Array<{ name: string; fingerprint: string }> = [];
    const checked: string[] = [];
    const saved = await saveConnectionToken(file, 'needs-token', SECRET, store, {
      approve: async (name, fingerprint) => { approved.push({ name, fingerprint }); return true; },
      check: async (spec) => { checked.push(spec.name); return ['search_docs']; },
    });
    expect(saved).toEqual({ ok: true, tools: ['search_docs'] });
    expect(approved).toHaveLength(1);
    expect(approved[0]!.fingerprint).not.toBe(oldFingerprint);
    expect(checked).toEqual(['needs-token']);
    const after = await readMcpConfigFile(file, 'user');
    expect(after.ok && after.servers.find((item) => item.name === 'needs-token')?.disabled).toBeFalsy();
    expect(await readFile(file, 'utf8')).not.toContain(SECRET);
    expect((await listConnections(file)).find((item) => item.name === 'needs-token')).toMatchObject({ hasToken: true, needsToken: false });
  });

  it('when the token does not get an answer, the server is kept with a plain reason, not removed', async () => {
    const store = new TokenStore(path.join(dir, 'tokens2.json'));
    await connect(deps()).run({ name: 'still-no', url: 'https://still.example.com/mcp' }, ctx);
    const saved = await saveConnectionToken(file, 'still-no', SECRET, store, { approve: async () => true, check: async () => [] });
    expect(saved).toMatchObject({ ok: false });
    expect(saved.ok === false && saved.reason).toContain('did not answer');
    expect((await listConnections(file)).map((item) => item.name)).toContain('still-no');
  });

  it('refuses a secret inside a command, an argument or an address, before anything is added', async () => {
    const before = await readFile(file, 'utf8');
    const tool = connect(deps());
    const cases: Array<Record<string, unknown>> = [
      { name: 'bad-one', command: 'node', args: ['server.js', '--token=' + SECRET] },
      { name: 'bad-two', command: 'node', args: ['server.js', '--api-key', SECRET] },
      { name: 'bad-three', command: 'curl', args: ['-H', 'Bearer ' + SECRET] },
      { name: 'bad-four', command: 'node', args: ['server.js', 'sk-' + 'a1b2c3d4e5f6g7h8i9j0k1l2'] },
      { name: 'bad-five', url: 'https://docs.example.com/mcp?key=' + SECRET },
      { name: 'bad-six', url: 'https://user:' + SECRET + '@docs.example.com/mcp' },
    ];
    for (const input of cases) {
      expect(secretInValue(input), JSON.stringify(input)).not.toBeNull();
      expect(tool.describe(input).preview, JSON.stringify(input)).toContain('not taken');
      expect(await tool.run(input, ctx), JSON.stringify(input)).toMatchObject({ failed: true });
    }
    expect(await readFile(file, 'utf8')).toBe(before);
    expect(secretInValue({ name: 'fine', command: 'node', args: ['server.js', '--port=8080'] })).toBeNull();
    expect(secretInValue({ name: 'fine', url: 'https://docs.example.com/mcp' })).toBeNull();
    expect(TOKEN_REFUSAL).toContain('Connections');
  });
});
