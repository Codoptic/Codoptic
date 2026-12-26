import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpError } from './errors';
import { DuplicateKeyError, parseJsonStrict } from './jsonStrict';
import { MAX_CONFIG_BYTES, parseMcpConfig } from './configFile';

/**
 * Changes to the person's own server list (~/.codoptic/mcp.json). Only this file is written from the Tool servers screen: a
 * project's mcp.json belongs to its repository. Every change is checked by the same parser a run uses, and the whole file is
 * checked before it is replaced, so a bad entry never leaves the file unreadable.
 */

export const USER_MCP_FILE = () => path.join(os.homedir(), '.codoptic', 'mcp.json');

type Raw = { mcpServers: Record<string, Record<string, unknown>> };

async function readRaw(file: string): Promise<Raw> {
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { mcpServers: {} };
    throw new McpError('mcp_config_unreadable', 'the server list cannot be read');
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) throw new McpError('mcp_config_unreadable', 'the server list is not a small regular file');
    const text = (await handle.readFile()).toString('utf8');
    const parsed = parseJsonStrict(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new McpError('mcp_config_invalid', 'the server list is not an object');
    const servers = (parsed as { mcpServers?: unknown }).mcpServers ?? {};
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new McpError('mcp_config_invalid', 'the server list has no "mcpServers" object');
    return { mcpServers: servers as Record<string, Record<string, unknown>> };
  } catch (error) {
    if (error instanceof McpError) throw error;
    if (error instanceof DuplicateKeyError) throw new McpError('mcp_config_duplicate_key', 'the server list has a repeated key');
    throw new McpError('mcp_config_invalid', 'the server list is not valid JSON');
  } finally {
    await handle.close();
  }
}

/** Writes the file only when the whole result parses as a user configuration, then replaces it atomically. */
async function writeRaw(file: string, raw: Raw): Promise<void> {
  const text = `${JSON.stringify(raw, null, 2)}\n`;
  const checked = parseMcpConfig(text, 'user');
  if (!checked.ok) throw new McpError(checked.code, checked.reason);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(file).catch(() => null);
  if (stat?.isSymbolicLink()) throw new McpError('mcp_config_unreadable', 'the server list is a symlink, which is refused');
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, text, { mode: 0o600 });
  await fs.rename(temp, file);
}

export interface NewServer {
  name: string;
  /** A remote server's address (https, or http on this computer). */
  url?: string;
  /** A local server's program, and its arguments. */
  command?: string;
  args?: string[];
}

/** Adds a server to the person's list. The name must be new; the entry is checked by the same rules as a run's. */
export async function addUserServer(file: string, server: NewServer): Promise<void> {
  const raw = await readRaw(file);
  if (raw.mcpServers[server.name] !== undefined) throw new McpError('mcp_server_exists', `a server called ${server.name} is already in the list`);
  const entry: Record<string, unknown> = server.url !== undefined ? { url: server.url } : { command: server.command, ...(server.args?.length ? { args: server.args } : {}) };
  raw.mcpServers[server.name] = entry;
  await writeRaw(file, raw);
}

/** Turns a server off (listed, never started) or back on. The approval does not change, so a turned-on server runs as before. */
export async function setUserServerDisabled(file: string, name: string, disabled: boolean): Promise<void> {
  const raw = await readRaw(file);
  const entry = raw.mcpServers[name];
  if (!entry) throw new McpError('mcp_server_missing', `no server called ${name} is in the list`);
  if (disabled) entry.disabled = true;
  else delete entry.disabled;
  await writeRaw(file, raw);
}

export async function removeUserServer(file: string, name: string): Promise<void> {
  const raw = await readRaw(file);
  if (raw.mcpServers[name] === undefined) throw new McpError('mcp_server_missing', `no server called ${name} is in the list`);
  delete raw.mcpServers[name];
  await writeRaw(file, raw);
}
