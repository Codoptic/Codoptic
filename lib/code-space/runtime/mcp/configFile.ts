import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { MCP_SERVER_NAME_PATTERN } from '../mcpApproval';
import { DuplicateKeyError, parseJsonStrict } from './jsonStrict';
import { McpError } from './errors';
import { USER_MCP_FILE } from './userFile';
import { expandTemplates, fillTemplates, hasTemplate, templateProblem } from './envTemplate';
import { parseCodexMcpServers } from './codexToml';
import { isOwnServerUrl } from '@/lib/security/ownServer';
import { POOL_PREFIXES } from '@/lib/agent/providers/keyPool';

/**
 * mcp.json, read strictly (MCP audit section 4a and F10, F11, F19, F20). A project file is `<repo>/mcp.json`; a user
 * file is `~/.codoptic/mcp.json`. Nothing here starts a process: a command is checked as one program path, never a
 * shell line, and the environment is an allow-list with the variables that change how programs load code refused.
 */

export const MAX_CONFIG_BYTES = 64 * 1024;
export const DEFAULT_TIMEOUT_MS = 30_000;
/** The longest timeout the file may set: a tool call may run this long (same as MAX_CALL_MS in session.ts). Starting and listing still stop after 120 s. */
const MAX_TIMEOUT_MS = 10 * 60_000;
const MIN_TIMEOUT_MS = 100;

/** A plugin's servers come from its own folder, which only an approval of that folder's exact files lets in (plugins.ts). */
export type McpScope = 'project' | 'user' | 'plugin';

/** A server's own sign-in settings. A pre-registered client and a fixed callback port are for servers that refuse dynamic registration. */
export interface OAuthSettings {
  clientId?: string;
  callbackPort?: number;
  scope?: string;
}

/**
 * Values may hold `${NAME}` templates until the server starts (expandServerSpec). The approval fingerprint is taken from
 * the template, so a changed variable never re-asks and the approval card shows the template, not the value.
 */
export interface StdioServerSpec {
  transport: 'stdio';
  name: string;
  scope: McpScope;
  command: string;
  args: string[];
  env: Record<string, string>;
  timeoutMs: number;
  /** True when the person's file gave no timeout, so timeoutMs is the default: a tool call then gets its own longer window (session.ts). */
  timeoutDefaulted?: boolean;
  /** Turned off by the person: listed, never started. */
  disabled?: boolean;
}

export interface HttpServerSpec {
  transport: 'http';
  name: string;
  scope: McpScope;
  url: string;
  headers: Record<string, string>;
  timeoutMs: number;
  timeoutDefaulted?: boolean;
  disabled?: boolean;
  oauth?: OAuthSettings;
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

/** Local names a server on this computer answers to. Only the person's own file may use them (see remoteUrlProblem). */
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1']);

/**
 * A remote server must use https. Plain http is allowed only for a server on this computer that the person added to their
 * own file: a project file is written by whoever wrote the repository, so it never gets that exception.
 */
export function remoteUrlProblem(url: URL, scope: McpScope): { code: string; reason: string } | null {
  if (url.username || url.password) return { code: 'mcp_config_invalid', reason: 'a server address may not carry a user name or password' };
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && scope === 'user' && LOOPBACK_NAMES.has(url.hostname)) return null;
  return { code: 'mcp_scheme_denied', reason: 'must use https (plain http is only for a server on this computer that you added yourself)' };
}

const OAUTH_KEYS = new Set(['clientId', 'callbackPort', 'scope']);
const SCOPE_TEXT = /^[A-Za-z0-9_.:/-]+( [A-Za-z0-9_.:/-]+)*$/;

function oauthOf(value: unknown, name: string): { ok: true; oauth?: OAuthSettings } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true };
  if (!isPlainObject(value)) return { ok: false, reason: `server "${name}" has an invalid oauth` };
  const unknown = Object.keys(value).find((key) => !OAUTH_KEYS.has(key));
  if (unknown) return { ok: false, reason: `server "${name}" oauth has an unknown key "${unknown.slice(0, 40)}"` };
  const oauth: OAuthSettings = {};
  if (value.clientId !== undefined) {
    if (typeof value.clientId !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(value.clientId)) return { ok: false, reason: `server "${name}" has an invalid oauth clientId` };
    oauth.clientId = value.clientId;
  }
  if (value.callbackPort !== undefined) {
    const port = value.callbackPort;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65_535) return { ok: false, reason: `server "${name}" has an invalid oauth callbackPort (1024 to 65535)` };
    oauth.callbackPort = port;
  }
  if (value.scope !== undefined) {
    if (typeof value.scope !== 'string' || value.scope.length > 512 || !SCOPE_TEXT.test(value.scope)) return { ok: false, reason: `server "${name}" has an invalid oauth scope` };
    oauth.scope = value.scope;
  }
  return { ok: true, oauth };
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
    const timeoutDefaulted = raw.timeoutMs === undefined;
    if (raw.disabled !== undefined && typeof raw.disabled !== 'boolean') return fail('mcp_config_invalid', `server "${name}" has an invalid disabled`);
    const disabled = raw.disabled === true;
    // Claude's SSE and WebSocket transports are not spoken here: refuse them by name, not as a broken HTTP server.
    if (raw.type !== undefined && raw.type !== 'http' && raw.type !== 'stdio') {
      return fail('mcp_transport_unsupported', `server "${name}" uses the ${String(raw.type).slice(0, 20)} transport, which Codoptic does not speak`);
    }
    if (raw.url !== undefined) {
      if (raw.command !== undefined) return fail('mcp_config_invalid', `server "${name}" has both a command and a url`);
      if (raw.type === 'stdio') return fail('mcp_config_invalid', `server "${name}" is type stdio but has a url`);
      const headers = isPlainObject(raw.headers) ? raw.headers : raw.headers === undefined ? {} : null;
      if (headers === null || typeof raw.url !== 'string') return fail('mcp_config_invalid', `server "${name}" has an invalid url or headers`);
      const oauth = oauthOf(raw.oauth, name);
      if (!oauth.ok) return fail('mcp_config_invalid', oauth.reason);
      const urlTemplate = templateProblem(raw.url);
      if (urlTemplate) return fail('mcp_config_invalid', `server "${name}" url ${urlTemplate}`);
      // A variable may fill the host or the path, but the scheme is written out, so the file says what kind of connection it makes.
      if (hasTemplate(raw.url) && !/^https:\/\//.test(raw.url) && !(scope === 'user' && /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(raw.url))) {
        return fail('mcp_scheme_denied', `server "${name}" must write out its scheme (https://) before any variable`);
      }
      let url: URL;
      try {
        // A digit is a valid host and a valid port, so one stand-in checks the shape of a templated address.
        url = new URL(hasTemplate(raw.url) ? fillTemplates(raw.url, '1') : raw.url);
      } catch {
        return fail('mcp_config_invalid', `server "${name}" has an invalid url`);
      }
      if (!hasTemplate(raw.url)) {
        const problem = remoteUrlProblem(url, scope);
        if (problem) return fail(problem.code, `server "${name}" ${problem.reason}`);
        if (isOwnServerUrl(url.toString())) return fail('mcp_own_server_denied', `server "${name}" points at Codoptic itself`);
      }
      const headerEntries: Record<string, string> = {};
      for (const [header, value] of Object.entries(headers)) {
        if (!HEADER_NAME.test(header) || typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > 4096) {
          return fail('mcp_config_invalid', `server "${name}" has an invalid header`);
        }
        if (templateProblem(value)) return fail('mcp_config_invalid', `server "${name}" header ${header} has an incomplete template`);
        headerEntries[header] = value;
      }
      const storedUrl = hasTemplate(raw.url) ? raw.url : url.toString();
      servers.push({ transport: 'http', name, scope, url: storedUrl, headers: headerEntries, timeoutMs, timeoutDefaulted, disabled, ...(oauth.oauth ? { oauth: oauth.oauth } : {}) });
      continue;
    }
    if (raw.oauth !== undefined) return fail('mcp_config_invalid', `server "${name}" has an oauth block but no url`);
    const command = raw.command;
    if (typeof command !== 'string') return fail('mcp_command_invalid', `server "${name}" needs a command or a url`);
    // A template is checked as a path with a stand-in value; the real value is checked again when the server starts.
    const problem = hasTemplate(command) ? (templateProblem(command) ?? commandProblem(fillTemplates(command, '/x'))) : commandProblem(command);
    if (problem) return fail('mcp_command_invalid', `server "${name}" command ${problem}`);
    const args = stringList(raw.args, 64);
    if (args === null) return fail('mcp_config_invalid', `server "${name}" has invalid args`);
    for (const arg of args) {
      if (templateProblem(arg)) return fail('mcp_config_invalid', `server "${name}" has an argument with an incomplete template`);
    }
    const env: Record<string, string> = {};
    if (raw.env !== undefined) {
      if (!isPlainObject(raw.env)) return fail('mcp_config_invalid', `server "${name}" has an invalid env`);
      for (const [key, value] of Object.entries(raw.env)) {
        if (!ENV_NAME.test(key)) return fail('mcp_config_invalid', `server "${name}" has an invalid env name`);
        if (DENIED_ENV.test(key)) return fail('mcp_env_denied', `server "${name}" may not set ${key}`);
        if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) {
          return fail('mcp_config_invalid', `server "${name}" has an invalid env value for ${key}`);
        }
        if (templateProblem(value)) return fail('mcp_config_invalid', `server "${name}" env ${key} has an incomplete template`);
        env[key] = value;
      }
    }
    servers.push({ transport: 'stdio', name, scope, command, args, env, timeoutMs, timeoutDefaulted, disabled });
  }
  return { ok: true, servers };
}

/** Reads a config file's text without following a symlink (F20). Missing is an empty text, not an error. */
async function readConfigText(file: string, label: string): Promise<{ ok: true; text: string | null } | { ok: false; code: string; reason: string }> {
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: true, text: null };
    if (code === 'ELOOP') return { ok: false, code: 'mcp_config_unreadable', reason: `${label} is a symlink, which is refused` };
    return { ok: false, code: 'mcp_config_unreadable', reason: `${label} cannot be read` };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, code: 'mcp_config_unreadable', reason: `${label} is not a regular file` };
    if (stat.size > MAX_CONFIG_BYTES) return { ok: false, code: 'mcp_config_too_large', reason: `the file is larger than ${MAX_CONFIG_BYTES} bytes` };
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
    return { ok: true, text: buffer.subarray(0, bytesRead).toString('utf8') };
  } finally {
    await handle.close();
  }
}

/** A server file as Claude Code and Cursor write it (JSON with `mcpServers`). */
export async function readMcpConfigFile(file: string, scope: McpScope = 'project'): Promise<McpConfigResult> {
  const read = await readConfigText(file, path.basename(file));
  if (!read.ok) return read;
  return read.text === null ? { ok: true, servers: [] } : parseMcpConfig(read.text, scope);
}

/** Codex's `config.toml`: only its `[mcp_servers]` tables are read, then checked as any other server file (audit F4). */
export async function readCodexConfigFile(file: string, scope: McpScope = 'project'): Promise<McpConfigResult> {
  const read = await readConfigText(file, path.basename(file));
  if (!read.ok) return read;
  if (read.text === null) return { ok: true, servers: [] };
  const parsed = parseCodexMcpServers(read.text);
  if (!parsed.ok) return fail('mcp_config_invalid', parsed.reason);
  return parseMcpConfig(JSON.stringify({ mcpServers: parsed.mcpServers }), scope);
}

/**
 * The project's servers, then the user's. The project reads its own `mcp.json`, and the server files other tools keep in the
 * repository (Claude Code's `.mcp.json`, Cursor's `.cursor/mcp.json`, Codex's `.codex/config.toml`), each under the same approval.
 * A name taken by an earlier file keeps the first one and reports the later as shadowed.
 */
export async function loadMcpServers(root: string, userFile = USER_MCP_FILE()): Promise<{ servers: McpServerSpec[]; findings: string[] }> {
  const findings: string[] = [];
  const servers: McpServerSpec[] = [];
  const names = new Set<string>();
  const projectFiles: Array<{ file: string; label: string; read: (file: string, scope: McpScope) => Promise<McpConfigResult> }> = [
    { file: 'mcp.json', label: 'project mcp.json', read: readMcpConfigFile },
    { file: '.mcp.json', label: 'project .mcp.json', read: readMcpConfigFile },
    { file: path.join('.cursor', 'mcp.json'), label: 'project .cursor/mcp.json', read: readMcpConfigFile },
    { file: path.join('.codex', 'config.toml'), label: 'project .codex/config.toml', read: readCodexConfigFile },
  ];
  for (const source of projectFiles) {
    const result = await source.read(path.join(root, source.file), 'project');
    if (!result.ok) {
      findings.push(`${source.label}: ${result.code}: ${result.reason}`);
      continue;
    }
    for (const server of result.servers) {
      if (names.has(server.name)) {
        findings.push(`${server.name}: ${source.label} server is shadowed by an earlier file of the same name`);
        continue;
      }
      names.add(server.name);
      servers.push(server);
    }
  }
  const user = await readMcpConfigFile(userFile, 'user');
  if (!user.ok) findings.push(`user mcp.json: ${user.code}: ${user.reason}`);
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

const OWN_KEYS = Object.values(POOL_PREFIXES).flat() as string[];
/** A variable that holds one of Codoptic's own keys (numbered ones included). */
export function isCodopticKeyName(name: string): boolean {
  return OWN_KEYS.some((prefix) => name === prefix || name.startsWith(`${prefix}_`)) || /^(CODOPTIC|SMTP|IMAP|CLOUDFLARE)_/.test(name);
}

/**
 * Fills the `${NAME}` templates of a server from the environment and checks the result with the same rules as a plain
 * value. A variable that is not set fails the server and names the variable; the value is never shown or kept.
 */
export function expandServerSpec(spec: McpServerSpec, env: Record<string, string | undefined>): { ok: true; spec: McpServerSpec } | { ok: false; code: string; reason: string } {
  const fail = (code: string, reason: string) => ({ ok: false as const, code, reason: `server "${spec.name}" ${reason}` });
  // The model and mail keys Codoptic runs on are the person's: only a server they added themself may be given one.
  const allowed = spec.scope === 'user' ? env : Object.fromEntries(Object.entries(env).filter(([name]) => !isCodopticKeyName(name)));
  const expand = (text: string) => expandTemplates(text, allowed);
  const missing = (variable: string) =>
    env[variable] && isCodopticKeyName(variable)
      ? fail('mcp_env_denied', `asks for ${variable}, which is one of Codoptic's own keys. Add the server to your own list to allow that`)
      : fail('mcp_env_missing', `needs the environment variable ${variable}, which is not set`);
  if (spec.transport === 'stdio') {
    const command = expand(spec.command);
    if (!command.ok) return missing(command.variable);
    const problem = commandProblem(command.value);
    if (problem) return fail('mcp_command_invalid', `command ${problem}`);
    const args: string[] = [];
    for (const arg of spec.args) {
      const value = expand(arg);
      if (!value.ok) return missing(value.variable);
      if (value.value.includes('\0') || value.value.length > 4096) return fail('mcp_config_invalid', 'has an argument that is too long or not text');
      args.push(value.value);
    }
    const envOut: Record<string, string> = {};
    for (const [key, raw] of Object.entries(spec.env)) {
      const value = expand(raw);
      if (!value.ok) return missing(value.variable);
      if (value.value.includes('\0') || value.value.length > 4096) return fail('mcp_config_invalid', `has an env value for ${key} that is too long or not text`);
      envOut[key] = value.value;
    }
    return { ok: true, spec: { ...spec, command: command.value, args, env: envOut } };
  }
  const url = expand(spec.url);
  if (!url.ok) return missing(url.variable);
  let resolved: URL;
  try {
    resolved = new URL(url.value);
  } catch {
    return fail('mcp_config_invalid', 'has an invalid url once its variables are filled');
  }
  // A plain address was checked when the file was read; only a value that a variable filled in is checked again here.
  if (hasTemplate(spec.url)) {
    const problem = remoteUrlProblem(resolved, spec.scope);
    if (problem) return fail(problem.code, problem.reason);
  }
  if (isOwnServerUrl(resolved.toString())) return fail('mcp_own_server_denied', 'points at Codoptic itself');
  const headers: Record<string, string> = {};
  for (const [name, raw] of Object.entries(spec.headers)) {
    const value = expand(raw);
    if (!value.ok) return missing(value.variable);
    if (/[\r\n\0]/.test(value.value) || value.value.length > 4096) return fail('mcp_config_invalid', `has an invalid header value for ${name}`);
    headers[name] = value.value;
  }
  return { ok: true, spec: { ...spec, url: resolved.toString(), headers } };
}

/** What the "Add by address or command" box means by its text: an address, a command, or a mistake to fix first. */
export type WhereAsked = { kind: 'address'; url: string } | { kind: 'command'; command: string } | { kind: 'problem'; says: string };

/** A file name with one of these endings is a program, not a host (`server.js`, `tool.py`), even though it has a dot. */
const FILE_ENDINGS = new Set(['js', 'mjs', 'cjs', 'ts', 'py', 'sh', 'exe', 'bin', 'json', 'rb', 'go', 'rs', 'jar', 'pl', 'php', 'md', 'txt']);
/** A dotted IPv4 address, with an optional port and path. Loopback and private addresses are reached over http, others over https. */
const IPV4 = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?:\/\S*)?$/;
/** A bracketed IPv6 address, with an optional port and path (`[::1]:3000/mcp`). */
const IPV6 = /^\[([0-9a-f:.]+)\](?::\d{1,5})?(?:\/\S*)?$/i;
const HOST = /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,63}))(:\d{1,5})?(\/\S*)?$/i;

/** http for loopback (127.x) and private (10.x, 192.168.x, 172.16-31.x, 169.254.x) IPv4 addresses; https otherwise. */
function schemeForIPv4(address: string): 'http' | 'https' {
  const [a, b] = address.split('.').map(Number);
  if (a === 127 || a === 10 || a === 169 && b === 254 || a === 192 && b === 168 || a === 172 && b !== undefined && b >= 16 && b <= 31) return 'http';
  return 'https';
}

/** http for loopback (::1), link-local (fe80::/10) and unique-local (fc00::/7) IPv6 addresses; https otherwise. */
function schemeForIPv6(address: string): 'http' | 'https' {
  const value = address.toLowerCase();
  if (value === '::1' || value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) return 'http';
  return 'https';
}

/**
 * Reads the box by its text (audit A3 F2). A full address is taken as it is. A host with no scheme (`mcp.notion.com/mcp`) is an
 * address with https:// put in front (http:// for localhost). A mistyped scheme (`htps://`) is a problem to fix, named in words.
 * Anything else is a command, checked as one by commandProblem.
 */
export function readWhere(input: string): WhereAsked {
  const text = input.trim();
  if (/^https?:\/\//i.test(text)) return { kind: 'address', url: text };
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (scheme) return { kind: 'problem', says: `Start it with https:// (it starts with ${scheme[1]}://).` };
  const v4 = IPV4.exec(text);
  if (v4) return { kind: 'address', url: `${schemeForIPv4(v4[1] ?? '')}://${text}` };
  const v6 = IPV6.exec(text);
  if (v6) return { kind: 'address', url: `${schemeForIPv6(v6[1] ?? '')}://${text}` };
  const host = HOST.exec(text);
  if (host && !(host[1] !== undefined && FILE_ENDINGS.has(host[1].toLowerCase()) && !host[2] && !host[3])) {
    const local = /^localhost(?::|\/|$)/i.test(text);
    return { kind: 'address', url: `${local ? 'http' : 'https'}://${text}` };
  }
  return { kind: 'command', command: text };
}
