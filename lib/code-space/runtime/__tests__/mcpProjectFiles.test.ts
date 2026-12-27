import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expandServerSpec, loadMcpServers, type HttpServerSpec, type StdioServerSpec } from '../mcp/configFile';
import { parseCodexMcpServers } from '../mcp/codexToml';

// Audit F4 (decision 4): the server files Claude Code, Cursor and Codex keep in a repository are read at run time, and their
// ${VAR} and ${env:VAR} are taken from the environment by name. A missing one is named, never stored.
let scratch: string;
let root: string;
const nobody = path.join(os.tmpdir(), 'no-such-user-mcp.json');

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'mcp-project-files-'));
  root = path.join(scratch, 'repo');
  await mkdir(path.join(root, '.cursor'), { recursive: true });
  await mkdir(path.join(root, '.codex'), { recursive: true });
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('server files other tools keep in the repository (audit F4)', () => {
  it('reads .mcp.json, .cursor/mcp.json and .codex/config.toml with their names, and keeps the variables as written', async () => {
    await writeFile(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${API_TOKEN}' } } } }));
    await writeFile(path.join(root, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: ['--flag'], env: { NOTES_TOKEN: '${env:NOTES_TOKEN}' } } } }));
    await writeFile(path.join(root, '.codex', 'config.toml'), '[mcp_servers.codexdocs]\nurl = "https://codex.example.com/mcp"\nbearer_token_env_var = "CODEX_TOKEN"\n');
    const { servers, findings } = await loadMcpServers(root, nobody);
    expect(servers.map((server) => server.name).sort()).toEqual(['codexdocs', 'docs', 'notes']);
    expect(findings).toEqual([]);
    const docs = servers.find((server) => server.name === 'docs') as HttpServerSpec;
    expect(docs.headers.Authorization).toBe('Bearer ${API_TOKEN}');
    const notes = servers.find((server) => server.name === 'notes') as StdioServerSpec;
    expect(notes.env.NOTES_TOKEN).toBe('${env:NOTES_TOKEN}');
  });

  it('fills ${VAR} and ${env:VAR} from the environment by name, and names a missing one plainly', async () => {
    await writeFile(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${API_TOKEN}' } } } }));
    await writeFile(path.join(root, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [], env: { NOTES_TOKEN: '${env:NOTES_TOKEN}' } } } }));
    const { servers } = await loadMcpServers(root, nobody);
    const docs = servers.find((server) => server.name === 'docs') as HttpServerSpec;
    const notes = servers.find((server) => server.name === 'notes') as StdioServerSpec;
    const filled = expandServerSpec(docs, { API_TOKEN: 'abc' });
    expect(filled.ok && filled.spec.transport === 'http' && filled.spec.headers.Authorization).toBe('Bearer abc');
    expect(expandServerSpec(docs, {})).toMatchObject({ ok: false, code: 'mcp_env_missing', reason: expect.stringContaining('API_TOKEN') });
    const set = expandServerSpec(notes, { NOTES_TOKEN: 'xyz' });
    expect(set.ok && set.spec.transport === 'stdio' && set.spec.env.NOTES_TOKEN).toBe('xyz');
    const unset = expandServerSpec(notes, {});
    expect(unset).toMatchObject({ ok: false, reason: expect.stringContaining('NOTES_TOKEN') });
    expect(JSON.stringify(unset)).not.toContain('xyz');
  });

  it('keeps the first file of a name and reports a later one as shadowed', async () => {
    await writeFile(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://one.example.com/mcp' } } }));
    await writeFile(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { docs: { type: 'http', url: 'https://two.example.com/mcp' } } }));
    const { servers, findings } = await loadMcpServers(root, nobody);
    expect(servers).toHaveLength(1);
    expect((servers[0] as HttpServerSpec).url).toBe('https://one.example.com/mcp');
    expect(findings).toEqual([expect.stringContaining('shadowed')]);
  });
});

describe('the Codex table reader', () => {
  it('reads a stdio server with its args and env, and a disabled one', () => {
    const parsed = parseCodexMcpServers([
      '# a comment',
      'model = "gpt"',
      '[mcp_servers.local]',
      'command = "/usr/bin/node"',
      'args = ["server.js", "--port=1"]',
      'enabled = false',
      '[mcp_servers.local.env]',
      'REGION = "eu"',
      '[profiles.work]',
      'model = "other"',
    ].join('\n'));
    expect(parsed).toEqual({ ok: true, mcpServers: { local: { command: '/usr/bin/node', args: ['server.js', '--port=1'], env: { REGION: 'eu' }, disabled: true } } });
  });

  it('refuses a line in the mcp_servers table it cannot read, rather than guessing', () => {
    expect(parseCodexMcpServers('[mcp_servers.x]\nurl = https://no-quotes')).toMatchObject({ ok: false });
  });

  it('reads a list written one item to a line, past settings of its own it does not know', () => {
    const parsed = parseCodexMcpServers(['notify = [', '  "say",', ']', 'started = 2026-01-01', '[mcp_servers.local]', 'command = "node"', 'args = [', '  "a#b", # why', '  "c",', ']'].join('\n'));
    expect(parsed).toEqual({ ok: true, mcpServers: { local: { command: 'node', args: ['a#b', 'c'] } } });
  });

  it('never lets a name in the file reach other objects', () => {
    parseCodexMcpServers('[mcp_servers.__proto__]\npolluted = "yes"\n[mcp_servers.constructor.env]\npolluted = "yes"\n[mcp_servers.x]\nenv = { __proto__ = { polluted = "yes" } }');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('names an unreadable line by its number, never its text, which may hold a key', () => {
    const parsed = parseCodexMcpServers('[mcp_servers.x]\ntoken sk-secret-value');
    expect(parsed).toMatchObject({ ok: false, reason: expect.stringContaining('line 2') });
    expect(JSON.stringify(parsed)).not.toContain('secret-value');
  });
});
