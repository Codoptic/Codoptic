import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseUserConfig, readPlugins, setPluginOption } from '../mcp/plugins';
import { TokenStore } from '../mcp/oauth';

// M9: a plugin's userConfig is asked for, its values are kept in the secret store, and a plugin server gets them as
// CLAUDE_PLUGIN_OPTION_<KEY>. A report says whether a value is set and never shows it.

let scratch: string;
let root: string;
let userFile: string;
let saved: string | undefined;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-userconfig-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  userFile = path.join(scratch, 'home', '.codoptic', 'mcp.json');
  saved = process.env.CODOPTIC_MCP_TOKEN_STORE;
  process.env.CODOPTIC_MCP_TOKEN_STORE = path.join(scratch, 'secrets.json');
  const plugin = path.join(scratch, 'home', '.codoptic', 'plugins', 'docs');
  await mkdir(path.join(plugin, '.claude-plugin'), { recursive: true });
  await writeFile(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({
    name: 'docs',
    userConfig: { api_key: { title: 'API key', sensitive: true }, region: { title: 'Region', type: 'string' }, bad: 'x', 'Bad-Key': { title: 'x' } },
  }));
  await writeFile(path.join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { api: { command: process.execPath, args: ['-e', '0'] } } }));
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_MCP_TOKEN_STORE;
  else process.env.CODOPTIC_MCP_TOKEN_STORE = saved;
  await rm(scratch, { recursive: true, force: true });
});

describe('plugin userConfig', () => {
  it('reads only well-formed keys, and marks secret ones', () => {
    const fields = parseUserConfig({ api_key: { sensitive: true }, region: { type: 'number' }, 'Bad-Key': {}, bad: 'x' });
    expect(fields.map((f) => f.key)).toEqual(['api_key', 'region']);
    expect(fields[0]?.sensitive).toBe(true);
    expect(fields[1]?.type).toBe('number');
  });

  it('shows each value as set or not set, never the value, and gives the server CLAUDE_PLUGIN_OPTION_*', async () => {
    const store = new TokenStore(process.env.CODOPTIC_MCP_TOKEN_STORE!);
    let [plugin] = (await readPlugins(root, userFile)).filter((p) => p.report.name === 'docs');
    expect(plugin?.report.userConfig.find((f) => f.key === 'api_key')?.set).toBe(false);
    await setPluginOption(store, 'docs', 'api_key', 'key-VALUE-42');
    [plugin] = (await readPlugins(root, userFile)).filter((p) => p.report.name === 'docs');
    expect(plugin?.report.userConfig.find((f) => f.key === 'api_key')?.set).toBe(true);
    expect(JSON.stringify(plugin?.report)).not.toContain('key-VALUE-42');
    const server = plugin?.servers.find((s) => s.name === 'docs-api');
    expect(server?.transport === 'stdio' && server.env.CLAUDE_PLUGIN_OPTION_API_KEY).toBe('key-VALUE-42');
  });

  it('refuses a value with a line break', async () => {
    await expect(setPluginOption(new TokenStore(process.env.CODOPTIC_MCP_TOKEN_STORE!), 'docs', 'region', 'a\nb')).rejects.toMatchObject({ code: 'mcp_option_invalid' });
  });
});
