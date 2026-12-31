/** Tic's real port to the Plugins service: a connected app is offered only when it is on and Tic may use it, and a block is never lifted. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ticAppsPort } from '../connectors/appsPort';
import { mcpTools } from '../connectors/mcp';
import { updatePermissions } from '@/lib/plugins/permissions';
import { USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { stateFile } from '@/lib/plugins/state';
import { fakeOpen, listed } from './appFakes';
import { useStateDir } from './adversary-harness';

useStateDir();

/** A list with one app, and the last check's tools for it: run_sql is a read, drop_db a delete. */
async function setupApp(over: { tic?: boolean; off?: boolean; state?: string } = {}): Promise<void> {
  const file = USER_MCP_FILE();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ mcpServers: { neon: { url: 'https://neon.example.com/mcp', ...(over.off ? { disabled: true } : {}) } } }));
  const tool = (name: string, kind: string) => ({ name, description: `${name} for neon.`, kind, pin: `pin-${name}`, legacyPin: `pin-${name}` });
  await writeFile(stateFile(), JSON.stringify({ version: 1, apps: { neon: { state: over.state ?? 'on', tools: [tool('run_sql', 'read'), tool('drop_db', 'delete')], rejected: 0 } } }));
  if (over.tic === false) await updatePermissions((store) => { store.apps.neon = { agents: { code: true, tic: false } }; });
}

const names = async (over: Parameters<typeof setupApp>[0] = {}) => {
  await setupApp(over);
  const tools = await mcpTools({ servers: [], apps: { port: ticAppsPort(), openApp: fakeOpen({ neon: { tools: [listed('run_sql'), listed('drop_db')] } }) } });
  return tools.map((tool) => tool.spec.name).filter((name) => name.startsWith('mcp__'));
};

describe('Tic\'s port to the connected apps', () => {
  it('offers an app that is on and used by Tic, its reads first', async () => {
    expect(await names()).toEqual(['mcp__neon__run_sql', 'mcp__neon__drop_db']);
  });

  it('never offers an app that is switched off', async () => {
    expect(await names({ off: true })).toEqual([]);
  });

  it('never offers an app that Tic is not allowed to use', async () => {
    expect(await names({ tic: false })).toEqual([]);
  });

  it('refuses a run of a tool when Tic is not allowed to use its app any more', async () => {
    await setupApp({});
    const tools = await mcpTools({ servers: [], apps: { port: ticAppsPort(), openApp: fakeOpen({ neon: { tools: [listed('run_sql')] } }) } });
    await updatePermissions((store) => { store.apps.neon = { agents: { code: true, tic: false } }; });
    const run = tools.find((tool) => tool.spec.name === 'mcp__neon__run_sql');
    const outcome = await run!.run({}, { ticId: 't', via: 'phone' });
    expect(outcome).toMatchObject({ failed: true });
    expect(outcome.text).toContain('is not allowed for Tic');
  });

  it('never lets Tic change the Plugins page', async () => {
    const answer = await ticAppsPort().act({ do: 'turn', id: 'neon', on: false });
    expect(answer).toMatchObject({ ok: false });
    expect(JSON.stringify(answer)).not.toContain('"view"');
  });
});
