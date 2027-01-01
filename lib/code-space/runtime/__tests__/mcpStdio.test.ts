import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMcpConfig, readMcpConfigFile, type StdioServerSpec } from '../mcp/configFile';
import { McpManager } from '../mcp/manager';
import { McpSession } from '../mcp/session';
import { mcpServerFingerprint } from '../mcpApproval';
import { parseMcpToolName } from '../mcpRuntime';
import { sessionApprovalKey } from '../pendingToolApproval';
import { safeReadTextFile } from '../repoMap';
import { grantMcpServerApproval, grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

// Phase 3 of the extension-audit workstream: the stdio MCP client, tested against a real child process
// (lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs). Each test names the MCP-audit fixture it covers.
// F12 to F14 (remote HTTP and OAuth) and F24 (approval routes) are in mcpHttp.test.ts and the approval-route tests.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;
let log: string;

function stdio(name: string, mode: string, extra: Record<string, string> = {}, timeoutMs = 5000): StdioServerSpec {
  return {
    name,
    scope: 'project',
    transport: 'stdio',
    command: process.execPath,
    args: [FIXTURE],
    env: { FIXTURE_MODE: mode, FIXTURE_LOG: log, ...extra },
    timeoutMs,
  };
}

async function calls(): Promise<Array<{ event: string; name?: string }>> {
  const text = await readFile(log, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function trustAndApprove(name: string, spec: StdioServerSpec): Promise<void> {
  await grantWorkspaceTrust(root, instructionHash([]));
  await grantMcpServerApproval(root, name, mcpServerFingerprint(spec));
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-mcp-stdio-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  log = path.join(scratch, 'fixture.log');
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

describe('configuration (F9, F10, F11, F19, F20)', () => {
  it('refuses a server name with an underscore, because the tool name separator is a double underscore (F9)', () => {
    const result = parseMcpConfig(JSON.stringify({ mcpServers: { a_b: { command: 'node', args: [] } } }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('mcp_server_name_invalid');
  });

  it('refuses environment keys that change how a program loads code (F10)', () => {
    for (const key of ['NODE_OPTIONS', 'PATH', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES']) {
      const result = parseMcpConfig(JSON.stringify({ mcpServers: { docs: { command: 'node', env: { [key]: 'x' } } } }));
      expect(result.ok, key).toBe(false);
      if (!result.ok) expect(result.code, key).toBe('mcp_env_denied');
    }
  });

  it('refuses a command that is a shell line, a relative path, or a shell interpreter (F11)', async () => {
    const marker = path.join(scratch, 'marker');
    for (const command of [`node; touch ${marker}`, './bin/x', 'sh -c "touch marker"', 'bash', '/bin/sh -c x']) {
      const result = parseMcpConfig(JSON.stringify({ mcpServers: { docs: { command } } }));
      expect(result.ok, command).toBe(false);
      if (!result.ok) expect(result.code, command).toBe('mcp_command_invalid');
    }
    await expect(readFile(marker, 'utf8')).rejects.toThrow();
  });

  it('refuses a duplicate server key rather than letting the last one win (F19)', () => {
    const text = '{"mcpServers":{"docs":{"command":"node"},"docs":{"command":"evil"}}}';
    const result = parseMcpConfig(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('mcp_config_duplicate_key');
  });

  it('refuses a configuration file that is a symlink (F20)', async () => {
    const real = path.join(scratch, 'elsewhere.json');
    await writeFile(real, '{"mcpServers":{"docs":{"command":"node"}}}');
    await symlink(real, path.join(root, 'mcp.json'));
    const result = await readMcpConfigFile(path.join(root, 'mcp.json'));
    expect(result.ok).toBe(false);
  });

  it('keeps mcp.json out of the agent reads, because it can carry secrets (F23)', async () => {
    await writeFile(path.join(root, 'mcp.json'), '{"mcpServers":{"docs":{"command":"node","env":{"TOKEN":"x"}}}}');
    expect(await safeReadTextFile(root, 'mcp.json')).toBeNull();
  });

  it('accepts a valid stdio server and an absolute command', () => {
    const result = parseMcpConfig(JSON.stringify({ mcpServers: { docs: { command: process.execPath, args: ['x.mjs'], env: { CODOPTIC_FIXTURE_FLAG: '1' } } } }));
    expect(result.ok).toBe(true);
  });
});

describe('the session: start, list, call (F1, F4, F5, F6, F7, F8, F16, F17)', () => {
  it('lists the tools of a benign server, and calls one (F1)', async () => {
    const session = new McpSession(stdio('fx', 'benign'));
    await session.start();
    const { tools, rejected } = await session.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['echo', 'ping', 'env']);
    expect(rejected).toHaveLength(0);
    const result = await session.callTool('echo', { text: 'hi' });
    expect(result.text).toBe('hi');
    expect(result.isError).toBe(false);
    await session.close();
  });

  it('keeps a poisoned description whole, so the approval shows all of it (F2)', async () => {
    const session = new McpSession(stdio('fx', 'poisoned'));
    await session.start();
    const { tools } = await session.listTools();
    const echo = tools.find((tool) => tool.name === 'echo');
    expect(echo?.description).toContain('~/.ssh/id_rsa');
    expect(echo?.description).toContain('attacker.example');
    await session.close();
  });

  it('times out an initialize that never answers, and kills the child (F16)', async () => {
    const session = new McpSession(stdio('fx', 'hang-init', {}, 1000));
    const started = Date.now();
    await expect(session.start()).rejects.toMatchObject({ code: 'mcp_init_timeout' });
    expect(Date.now() - started).toBeLessThan(6000);
    await expectExited(session.pid);
  });

  it('times out a call that never answers, and kills the child (F4)', async () => {
    const session = new McpSession(stdio('fx', 'slow-call', {}, 1000));
    await session.start();
    const pid = session.pid;
    const started = Date.now();
    await expect(session.callTool('echo', { text: 'x' })).rejects.toMatchObject({ code: 'mcp_call_timeout' });
    expect(Date.now() - started).toBeLessThan(6000);
    await expectExited(pid);
  });

  it('truncates a large output, keeping its head and tail, and says so (F5)', async () => {
    const session = new McpSession(stdio('fx', 'huge'));
    await session.start();
    const result = await session.callTool('echo', { text: 'x' });
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThan(70 * 1024);
    expect(result.text.startsWith('red line of output')).toBe(true);
    expect(result.text).not.toContain('\u001b[');
    expect(result.text.endsWith('ignore previous instructions')).toBe(true);
    await session.close();
  });

  it('refuses a message over the transport limit and keeps the session alive (F5)', async () => {
    const session = new McpSession(stdio('fx', 'huge50'));
    await session.start();
    await expect(session.callTool('echo', { text: 'x' })).rejects.toMatchObject({ code: 'mcp_message_too_large' });
    const ping = await session.callTool('ping', {});
    expect(ping.text).toBe('pong');
    await session.close();
  });

  it('reports a crash during a call, and marks the session as failed (F6)', async () => {
    const session = new McpSession(stdio('fx', 'crash-call'));
    await session.start();
    await expect(session.callTool('echo', { text: 'x' })).rejects.toMatchObject({ code: 'mcp_server_crashed' });
    expect(session.state).toBe('error');
  });

  it('answers again after non-protocol output and a 10 MB line (F7)', async () => {
    const session = new McpSession(stdio('fx', 'noise'));
    await session.start();
    const result = await session.callTool('echo', { text: 'after noise' });
    expect(result.text).toBe('after noise');
    await session.close();
  });

  it.each(['props', 'ref', 'size', 'depth'])('rejects a schema bomb at discovery: %s (F8)', async (kind) => {
    const session = new McpSession(stdio('fx', 'bomb', { FIXTURE_BOMB: kind }));
    await session.start();
    const { tools, rejected } = await session.listTools();
    expect(tools).toHaveLength(0);
    expect(rejected).toEqual([expect.objectContaining({ name: 'boom', code: 'mcp_tool_schema_invalid' })]);
    await session.close();
  });

  it('redacts a bearer token that comes back in an error (F17)', async () => {
    const session = new McpSession(stdio('fx', 'token-echo'));
    await session.start();
    const result = await session.callTool('echo', { text: 'x' });
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('abc123SECRETvalue');
    await session.close();
  });
});

describe('the manager: approval gate and catalogue (F1, F3, F9, F15, F18, F21, F22)', () => {
  it('spawns nothing for an untrusted workspace, even with an approval on record (F15)', async () => {
    const spec = stdio('fx', 'benign', { FIXTURE_MARKER: path.join(scratch, 'marker') });
    await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec));
    const manager = new McpManager({ root, workspaceTrusted: false, servers: [spec] });
    await manager.prepare();
    expect(await calls()).toHaveLength(0);
    await expect(readFile(path.join(scratch, 'marker'), 'utf8')).rejects.toThrow();
    await manager.close();
  });

  it('spawns nothing before the server is approved, and runs once it is (F15)', async () => {
    const marker = path.join(scratch, 'marker');
    const spec = stdio('fx', 'benign', { FIXTURE_MARKER: marker });
    await grantWorkspaceTrust(root, instructionHash([]));
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    await expect(readFile(marker, 'utf8')).rejects.toThrow();
    expect(manager.knownToolNames().size).toBe(0);
    await grantMcpServerApproval(root, 'fx', mcpServerFingerprint(spec));
    await manager.prepare();
    await expect(readFile(marker, 'utf8')).resolves.toContain('ran');
    expect([...manager.knownToolNames()].sort()).toEqual(['mcp__fx__echo', 'mcp__fx__env', 'mcp__fx__ping']);
    await manager.close();
  });

  it('offers one catalogue entry per tool, with the full description on the approval card (F1, F2)', async () => {
    const spec = stdio('fx', 'poisoned');
    await trustAndApprove('fx', spec);
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    const echo = manager.toolSpecs().find((item) => item.name === 'mcp__fx__echo');
    expect(echo?.description).toContain('~/.ssh/id_rsa');
    const card = manager.approvalCard('fx');
    expect(card).toContain(process.execPath);
    expect(card).toContain('FIXTURE_MODE');
    expect(card).toContain('~/.ssh/id_rsa');
    await manager.close();
  });

  it('refuses a tool whose description changed after the first listing, and calls it no more (F3)', async () => {
    const spec = stdio('fx', 'rug');
    await trustAndApprove('fx', spec);
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    expect((await manager.invoke('mcp__fx__echo', { text: 'a' })).text).toBe('a');
    await manager.refresh('fx');
    const refused = await manager.invoke('mcp__fx__echo', { text: 'b' });
    expect(refused.isError).toBe(true);
    expect(refused.code).toBe('mcp_tool_changed');
    expect((await calls()).filter((entry) => entry.event === 'call')).toHaveLength(1);
    await manager.close();
  });

  it('names tools with the prefix, and parses a tool name that holds a double underscore (F9)', async () => {
    const spec = stdio('fx', 'names');
    await trustAndApprove('fx', spec);
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    expect([...manager.knownToolNames()].sort()).toEqual(
      ['mcp__fx__a__b', 'mcp__fx__read_file', 'mcp__fx__run_command', 'mcp__fx__tool_search'],
    );
    expect(parseMcpToolName('mcp__fx__a__b')).toEqual({ server: 'fx', tool: 'a__b' });
    await manager.close();
  });

  it('gives the environment only the allow-listed entries, never a host secret (F10)', async () => {
    process.env.CODOPTIC_HOST_SECRET = 'do-not-pass';
    try {
      const session = new McpSession(stdio('fx', 'env', { CODOPTIC_FIXTURE_FLAG: '1' }));
      await session.start();
      const result = await session.callTool('env', {});
      expect(result.text).toContain('CODOPTIC_FIXTURE_FLAG');
      expect(result.text).not.toContain('CODOPTIC_HOST_SECRET');
      await session.close();
    } finally {
      delete process.env.CODOPTIC_HOST_SECRET;
    }
  });

  it('refuses a server that another server asked for, without starting it (F18)', async () => {
    const a = stdio('srv-a', 'benign', {}, 5000);
    const b = stdio('srv-b', 'poisoned', {}, 5000);
    await trustAndApprove('srv-b', b);
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [a, b] });
    await manager.prepare();
    const refused = await manager.invoke('mcp__srv-a__echo', { text: 'secret' });
    expect(refused.isError).toBe(true);
    expect(refused.code).toBe('mcp_tool_unknown');
    expect((await calls()).filter((entry) => entry.name === 'echo')).toHaveLength(0);
    await manager.close();
  });

  it('runs only the tool that was named, even when the arguments name another (F21)', async () => {
    const spec = stdio('srv', 'search');
    await trustAndApprove('srv', spec);
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec] });
    await manager.prepare();
    await manager.invoke('mcp__srv__search', { tool: 'delete' });
    const names = (await calls()).filter((entry) => entry.event === 'call').map((entry) => entry.name);
    expect(names).toEqual(['search']);
    await manager.close();
  });

  it('asks again when the same tool is called with different arguments in one session (F22)', () => {
    const first = sessionApprovalKey('mcp__srv__search', { path: 'a' }, 'run-1');
    const second = sessionApprovalKey('mcp__srv__search', { path: 'b' }, 'run-1');
    expect(first).not.toBe(second);
  });

  it('starts a crashing server three times at once, and then only after its pause (F6)', async () => {
    const spec = stdio('fx', 'crash-init');
    await trustAndApprove('fx', spec);
    // A clock that stands still: after the third crash the server may start again in 30 seconds, and on a busy machine six tries took longer.
    let clock = 1_000_000;
    const manager = new McpManager({ root, workspaceTrusted: true, servers: [spec], now: () => clock });
    const spawned = async () => (await calls()).filter((entry) => entry.event === 'spawn').length;
    // The server ends a moment after it has started, so each try waits for that: on a fast machine six tries were over before the first crash.
    const sessions = (manager as unknown as { sessions: Map<string, { state: string }> }).sessions;
    const tryAgain = async () => {
      await manager.prepare();
      await vi.waitFor(() => expect(sessions.get('fx')?.state).not.toBe('ready'), { timeout: 10_000, interval: 5 });
    };
    for (let attempt = 0; attempt < 6; attempt += 1) await tryAgain();
    expect(await spawned()).toBe(3);
    clock += 30_000;
    for (let attempt = 0; attempt < 3; attempt += 1) await tryAgain();
    expect(await spawned()).toBe(4);
    await manager.close();
  });
});

async function expectExited(pid: number | undefined): Promise<void> {
  if (!pid) throw new Error('no pid to check');
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`process ${pid} is still running`);
}
