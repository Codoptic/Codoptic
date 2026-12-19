import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MCP_SERVER_NAME_PATTERN } from '../mcpApproval';
import { DuplicateKeyError, parseJsonStrict } from './jsonStrict';
import { McpError } from './errors';

/**
 * mcp.json, read strictly (MCP audit section 4a and F10, F11, F19, F20). A project file is `<repo>/mcp.json`; a user
 * file is `~/.codoptic/mcp.json`. Nothing here starts a process: a command is checked as one program path, never a
 * shell line, and the environment is an allow-list with the variables that change how programs load code refused.
 */

export const MAX_CONFIG_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 100;

export type McpScope = 'project' | 'user';

export interface StdioServerSpec {
  transport: 'stdio';
  name: string;
  scope: McpScope;
  command: string;
  args: string[];
  env: Record<string, string>;
  timeoutMs: number;
}

export interface HttpServerSpec {
  transport: 'http';
  name: string;
  scope: McpScope;
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
}

export type McpServerSpec = StdioServerSpec | HttpServerSpec;

export type McpConfigResult = { ok: true; servers: McpServerSpec[] } | { ok: false; code: string; reason: string };

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe']);
const DENIED_ENV =
  /^(PATH|NODE_OPTIONS|NODE_PATH|NODE_EXTRA_CA_CERTS|LD_.*|DYLD_.*|BASH_ENV|ENV|IFS|SHELLOPTS|BASHOPTS|PROMPT_COMMAND|PYTHON.*|PERL.*|RUBYOPT|RUBYLIB|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS)$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;

function fail(code: string, reason: string): { ok: false; code: string; reason: string } {
  return { ok: false, code, reason };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Returns why a command is not one program path, or null when it is. */
export function commandProblem(command: string): string | null {
  if (!command || command.length > 512) return 'is empty or longer than 512 characters';
  if (/\s/.test(command) || /[;|&$`<>(){}*?'"\\\0]/.test(command)) {
    return 'must be one program path, with no spaces or shell characters';
  }
  if (SHELLS.has(path.basename(command).toLowerCase())) return 'shell interpreters are not allowed; name the program itself';
  if (command.includes('/')) return path.isAbsolute(command) ? null : 'a path must be absolute';
  if (!/^[A-Za-z0-9._+-]+$/.test(command)) return 'is not a plain program name';
  return null;
}

function stringList(value: unknown, limit: number): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) return null;
  if (!value.every((item) => typeof item === 'string' && item.length <= 4096 && !item.includes('\0'))) return null;
  return value as string[];
}

function timeoutOf(value: unknown): number | null {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_TIMEOUT_MS || value > MAX_TIMEOUT_MS) return null;
  return value;
}

export function parseMcpConfig(text: string, scope: McpScope = 'project'): McpConfigResult {
  if (Buffer.byteLength(text, 'utf8') > MAX_CONFIG_BYTES) return fail('mcp_config_too_large', `the file is larger than ${MAX_CONFIG_BYTES} bytes`);
  let parsed: unknown;
  try {
    parsed = parseJsonStrict(text);
  } catch (error) {
    if (error instanceof DuplicateKeyError) return fail('mcp_config_duplicate_key', error.message);
    return fail('mcp_config_invalid', 'the file is not valid JSON');
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.mcpServers)) return fail('mcp_config_invalid', 'expected a "mcpServers" object');
  const servers: McpServerSpec[] = [];
  for (const [name, raw] of Object.entries(parsed.mcpServers)) {
    if (!MCP_SERVER_NAME_PATTERN.test(name)) {
      return fail('mcp_server_name_invalid', `server name "${name.slice(0, 40)}" must be lowercase letters, digits and hyphens, starting with a letter`);
    }
    if (!isPlainObject(raw)) return fail('mcp_config_invalid', `server "${name}" must be an object`);
    const timeoutMs = timeoutOf(raw.timeoutMs);
    if (timeoutMs === null) return fail('mcp_config_invalid', `server "${name}" has an invalid timeoutMs`);
    if (raw.url !== undefined) {
      if (raw.command !== undefined) return fail('mcp_config_invalid', `server "${name}" has both a command and a url`);
      const headers = isPlainObject(raw.headers) ? raw.headers : raw.headers === undefined ? {} : null;
      if (headers === null || typeof raw.url !== 'string') return fail('mcp_config_invalid', `server "${name}" has an invalid url or headers`);
      let url: URL;
      try {
        url = new URL(raw.url);
      } catch {
        return fail('mcp_config_invalid', `server "${name}" has an invalid url`);
      }
      if (url.protocol !== 'https:') return fail('mcp_scheme_denied', `server "${name}" must use https`);
      const headerEntries: Record<string, string> = {};
      for (const [header, value] of Object.entries(headers)) {
        if (!HEADER_NAME.test(header) || typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > 4096) {
          return fail('mcp_config_invalid', `server "${name}" has an invalid header`);
        }
        headerEntries[header] = value;
      }
      servers.push({ transport: 'http', name, scope, url: url.toString(), headers: headerEntries, timeoutMs });
      continue;
    }
    const command = raw.command;
    if (typeof command !== 'string') return fail('mcp_command_invalid', `server "${name}" needs a command or a url`);
    const problem = commandProblem(command);
    if (problem) return fail('mcp_command_invalid', `server "${name}" command ${problem}`);
    const args = stringList(raw.args, 64);
    if (args === null) return fail('mcp_config_invalid', `server "${name}" has invalid args`);
    const env: Record<string, string> = {};
    if (raw.env !== undefined) {
      if (!isPlainObject(raw.env)) return fail('mcp_config_invalid', `server "${name}" has an invalid env`);
      for (const [key, value] of Object.entries(raw.env)) {
        if (!ENV_NAME.test(key)) return fail('mcp_config_invalid', `server "${name}" has an invalid env name`);
        if (DENIED_ENV.test(key)) return fail('mcp_env_denied', `server "${name}" may not set ${key}`);
        if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) {
          return fail('mcp_config_invalid', `server "${name}" has an invalid env value for ${key}`);
        }
        env[key] = value;
      }
    }
    servers.push({ transport: 'stdio', name, scope, command, args, env, timeoutMs });
  }
  return { ok: true, servers };
}

/** Reads a config file without following a symlink (F20). Missing is an empty list, not an error. */
export async function readMcpConfigFile(file: string, scope: McpScope = 'project'): Promise<McpConfigResult> {
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: true, servers: [] };
    if (code === 'ELOOP') return fail('mcp_config_unreadable', 'mcp.json is a symlink, which is refused');
    return fail('mcp_config_unreadable', 'mcp.json cannot be read');
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return fail('mcp_config_unreadable', 'mcp.json is not a regular file');
    if (stat.size > MAX_CONFIG_BYTES) return fail('mcp_config_too_large', `the file is larger than ${MAX_CONFIG_BYTES} bytes`);
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
    return parseMcpConfig(buffer.subarray(0, bytesRead).toString('utf8'), scope);
  } finally {
    await handle.close();
  }
}

/** The project's servers and the user's. A name used by both keeps the project's and reports the user's as shadowed. */
export async function loadMcpServers(root: string, userFile = path.join(os.homedir(), '.codoptic', 'mcp.json')): Promise<{ servers: McpServerSpec[]; findings: string[] }> {
  const findings: string[] = [];
  const project = await readMcpConfigFile(path.join(root, 'mcp.json'), 'project');
  const user = await readMcpConfigFile(userFile, 'user');
  if (!project.ok) findings.push(`project mcp.json: ${project.code}: ${project.reason}`);
  if (!user.ok) findings.push(`user mcp.json: ${user.code}: ${user.reason}`);
  const servers: McpServerSpec[] = project.ok ? [...project.servers] : [];
  const names = new Set(servers.map((server) => server.name));
  for (const server of user.ok ? user.servers : []) {
    if (names.has(server.name)) {
      findings.push(`${server.name}: user server is shadowed by the project server of the same name`);
      continue;
    }
    servers.push(server);
  }
  return { servers, findings };
}

export function asMcpError(result: { code: string; reason: string }): McpError {
  return new McpError(result.code, result.reason);
}
