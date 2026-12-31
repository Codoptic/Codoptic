import { randomBytes } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withFileLock } from '../fileLock';
import { McpError } from './errors';
import { DuplicateKeyError, parseJsonStrict } from './jsonStrict';
import { MAX_CONFIG_BYTES, parseMcpConfig } from './configFile';
import { bearerReference, setSecret } from './secretRefs';
import type { TokenStore } from './oauth';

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
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(temp, text, { mode: 0o600 });
  await fs.rename(temp, file);
}

/** One change at a time: read, change and write under a lock, so two apps connected together are both kept. */
async function changing<T>(file: string, change: (raw: Raw) => Promise<T> | T): Promise<T> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(file, async () => change(await readRaw(file)));
}

export interface NewServer {
  name: string;
  /** A remote server's address (https, or http on this computer). */
  url?: string;
  /** A bearer token typed for a remote server. It is stored as a secret; the list holds only a reference to it. */
  token?: string;
  /** A local server's program, and its arguments. */
  command?: string;
  args?: string[];
}

/** Adds a server to the person's list. The name must be new; the entry is checked by the same rules as a run's. */
export async function addUserServer(file: string, server: NewServer, secrets?: TokenStore): Promise<void> {
  return changing(file, async (raw) => {
    if (raw.mcpServers[server.name] !== undefined) throw new McpError('mcp_server_exists', `a server called ${server.name} is already in the list`);
    if (server.token !== undefined && (server.url === undefined || !secrets)) throw new McpError('mcp_token_refused', 'a token can be kept only for a remote server');
    const entry: Record<string, unknown> = server.url !== undefined ? { url: server.url } : { command: server.command, ...(server.args?.length ? { args: server.args } : {}) };
    if (server.token !== undefined && secrets) {
      // The secret is stored and read back before the list refers to it.
      await setSecret(secrets, server.name, server.token);
      entry.headers = { Authorization: bearerReference(server.name) };
    }
    raw.mcpServers[server.name] = entry;
    await writeRaw(file, raw);
  });
}

/** A header whose value is a credential: Authorization, or a name that says key, token or secret. */
const CREDENTIAL_HEADER = /^(authorization|.*(key|token|secret).*)$/i;

/**
 * Moves plain credentials typed into the person's own list behind a reference, one server at a time. Each value is stored and read
 * back before the list is rewritten, so a failed store leaves the list as it was. Returns the number of headers moved.
 */
export async function moveLiteralHeaders(file: string, secrets: TokenStore): Promise<number> {
  return changing(file, async (raw) => {
    let moved = 0;
    for (const [serverName, entry] of Object.entries(raw.mcpServers)) {
      const headers = entry.headers;
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) continue;
      const next: Record<string, string> = {};
      for (const [header, value] of Object.entries(headers as Record<string, unknown>)) {
        if (typeof value !== 'string' || value.includes('{secret:') || value.includes('${') || !CREDENTIAL_HEADER.test(header)) {
          next[header] = value as string;
          continue;
        }
        const bearer = /^Bearer\s+/i.exec(value);
        const secretValue = bearer ? value.slice(bearer[0].length) : value;
        const secretName = `${serverName}-${header}`.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').slice(0, 32).replace(/-$/, '');
        await setSecret(secrets, secretName, secretValue);
        next[header] = bearer ? `Bearer {secret:${secretName}}` : `{secret:${secretName}}`;
        moved += 1;
      }
      if (moved > 0 && Object.keys(next).length > 0) entry.headers = next;
    }
    if (moved > 0) await writeRaw(file, raw);
    return moved;
  });
}

/** Turns a server off (listed, never started) or back on. The approval does not change, so a turned-on server runs as before. */
export async function setUserServerDisabled(file: string, name: string, disabled: boolean): Promise<void> {
  return changing(file, async (raw) => {
    const entry = raw.mcpServers[name];
    if (!entry) throw new McpError('mcp_server_missing', `no server called ${name} is in the list`);
    if (disabled) entry.disabled = true;
    else delete entry.disabled;
    await writeRaw(file, raw);
  });
}

/** Sets the client id an app gives its apps (oauth.clientId), for an app whose own page gives the person one. */
export async function setUserServerClientId(file: string, name: string, clientId: string): Promise<void> {
  return changing(file, async (raw) => {
    const entry = raw.mcpServers[name];
    if (!entry) throw new McpError('mcp_server_missing', `no server called ${name} is in the list`);
    entry.oauth = { ...(entry.oauth && typeof entry.oauth === 'object' ? (entry.oauth as Record<string, unknown>) : {}), clientId };
    await writeRaw(file, raw);
  });
}

export async function removeUserServer(file: string, name: string): Promise<void> {
  return changing(file, async (raw) => {
    if (raw.mcpServers[name] === undefined) throw new McpError('mcp_server_missing', `no server called ${name} is in the list`);
    delete raw.mcpServers[name];
    await writeRaw(file, raw);
  });
}
