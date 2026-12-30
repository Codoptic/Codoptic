/** A connected app's address, sign-in and own client id come from the person's own list entry, as the Plugins page saved them. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { specOf } from '../connectors/apps';
import { USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { connectedApp } from './appFakes';
import { useStateDir } from './adversary-harness';

useStateDir();

async function writeList(servers: Record<string, unknown>): Promise<string> {
  const file = USER_MCP_FILE();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ mcpServers: servers }));
  return file;
}

describe('specOf: the person\'s own list entry', () => {
  it('reads the address and the own client id the person gave', async () => {
    await writeList({ linear: { url: 'https://mcp.linear.app/mcp', oauth: { clientId: 'my-client-1' } } });
    const spec = await specOf(connectedApp('linear', []));
    expect(spec).toMatchObject({ transport: 'http', name: 'linear', url: 'https://mcp.linear.app/mcp', oauth: { clientId: 'my-client-1' } });
  });

  it('reads an app with a key the person typed, through its header reference and never the key itself', async () => {
    await writeList({ github: { url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer {secret:github}' } } });
    const spec = await specOf(connectedApp('github', []));
    expect(spec?.transport).toBe('http');
    expect(JSON.stringify(spec)).not.toMatch(/ghp_|Bearer [A-Za-z0-9]{10,}/);
  });

  it('is null for an app that is not in the list', async () => {
    await writeList({});
    expect(await specOf(connectedApp('gone', []))).toBeNull();
  });
});
