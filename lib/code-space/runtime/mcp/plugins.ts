import { createHash } from 'node:crypto';
import { lstatSync, promises as fs, readdirSync, type BigIntStats, type Dirent } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mcpServerFingerprint, MCP_SERVER_NAME_PATTERN } from '../mcpApproval';
import { EVERY_PROJECT, grantMcpServerApproval, grantPluginApproval, isPluginApproved, revokeMcpServerApproval, revokePluginApproval } from '../workspaceTrust';
import { parseMcpConfig, type McpServerSpec } from './configFile';
import { McpError } from './errors';
import { USER_MCP_FILE } from './userFile';
import { defaultTokenStore, type TokenStore } from './oauth';

/**
 * Claude-format plugins, read as data (plugins study section 5). A plugin is a folder with skills, commands, agents, hooks and MCP
 * servers. Codoptic reads only three places: the person's ~/.codoptic/plugins (next to their mcp.json), and a project's
 * .claude/plugins and .codoptic/plugins. Nothing in it is used until the person approved this folder's exact files: a changed file
 * asks again. What is read, hashed and approved is what Codoptic uses (PARTS). A plugin that starts a program of its own is read
 * whole, since that program can load any file beside it. A part that cannot be read (a symlink, too many files or bytes) refuses it.
 */

const MAX_FILES = 2_000;
const MAX_BYTES = 20 * 1024 * 1024;

/** One value a plugin asks the person for (its manifest's userConfig). `set` says a value is stored; the value is never shown. */
export interface UserConfigField {
  key: string;
  title: string;
  type: 'string' | 'number' | 'boolean';
  sensitive: boolean;
  set: boolean;
}

export interface PluginReport {
  name: string;
  /** Set when the plugin was added from a git address: the address, branch or tag, commit, and marketplace folder. Added by the status route. */
  gitSource?: { url: string; commit: string; ref?: string; folder?: string };
  /** The values the plugin asks for, in the manifest's order. */
  userConfig: UserConfigField[];
  source: 'user' | 'project';
  digest: string;
  approved: boolean;
  skills: string[];
  commands: string[];
  agents: string[];
  /** The hook events the plugin names. Once approved, its hooks run on the events this build fires. */
  hookEvents: string[];
  /** Names of the servers the plugin ships, as they will appear (plugin name first). Values are never listed. */
  servers: string[];
  problems: string[];
}

interface PluginRead {
  report: PluginReport;
  /** The folder on disk. Not sent to the screen; approvals are keyed by it. */
  dir: string;
  servers: McpServerSpec[];
  /** The exact bytes the digest was taken from. What a run uses comes from here, so it is what was approved. */
  files: Map<string, Buffer>;
  /** Part of the folder could not be read, so its digest does not cover everything in it. Such a plugin is never approved. */
  incomplete: boolean;
}

/** Everything Codoptic takes from a plugin. The rest of the folder (docs, tests, a whole repository) is never used. */
const PARTS = new Set(['.claude-plugin', '.mcp.json', 'skills', 'commands', 'agents', 'hooks']);

interface KeptFile { stamp: string; content: Buffer }

/**
 * The files of each plugin folder as last read. Every model turn asks for the plugins several times, and reading and hashing every
 * file each time cost a run with a thousand plugin files tens of thousands of reads. The folder is still walked every time; a file is
 * read again when its stamp differs. The stamp holds the change time (ctime), which every write moves and no program can set back,
 * so a changed file never keeps an old approval.
 */
const keptFolders = new Map<string, { kept: Map<string, KeptFile>; files: Map<string, Buffer> }>();
/**
 * The walk asks the disk directly. Each awaited call is a round trip through the thread pool, and a thousand of them in a row took
 * about 0.4 s of every walk; asked directly, the same walk takes a few milliseconds.
 */
const listNow = (dir: string): Dirent[] | null => {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
};
const statNow = (file: string): BigIntStats | null => {
  try {
    return lstatSync(file, { bigint: true });
  } catch {
    return null;
  }
};
/** A file changed this recently is read again next time: a second write in the same clock tick would leave the stamp as it was. */
const SETTLED_MS = 2_000;

async function readFolder(dir: string, only?: ReadonlySet<string>): Promise<{ files: Map<string, Buffer>; problems: string[] }> {
  const files = new Map<string, Buffer>();
  const folderKey = `${only ? 'parts' : 'all'}\0${dir}`;
  const before = keptFolders.get(folderKey);
  const kept = new Map<string, KeptFile>();
  let reread = false;
  const problems: string[] = [];
  let bytes = 0;
  let stopped = false;
  const walk = async (current: string, rel: string): Promise<void> => {
    const entries = listNow(current);
    if (!entries) {
      problems.push(`${rel || 'the folder'} cannot be read`);
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (stopped) return;
      if (!rel && only && !only.has(entry.name)) continue;
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        problems.push(`${relPath} is a symlink, which is refused`);
        continue;
      }
      if (entry.isDirectory()) {
        await walk(path.join(current, entry.name), relPath);
        continue;
      }
      if (!entry.isFile()) {
        problems.push(`${relPath} is not a regular file, which is refused`);
        continue;
      }
      if (files.size >= MAX_FILES) {
        problems.push(`more than ${MAX_FILES} files, which is refused`);
        stopped = true;
        return;
      }
      const abs = path.join(current, entry.name);
      // The stamp is taken before the read, so a write in between is seen next time.
      const info = statNow(abs);
      const size = info ? Number(info.size) : Infinity;
      const stamp = info && `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
      const known = before?.kept.get(relPath);
      const same = stamp && known?.stamp === stamp ? known.content : null;
      if (!same) reread = true;
      const content = bytes + size > MAX_BYTES ? null : (same ?? (await fs.readFile(abs).catch(() => null)));
      if (content && info && stamp && Date.now() - Number(info.ctimeNs / 1_000_000n) > SETTLED_MS) kept.set(relPath, { stamp, content });
      if (!content && size !== Infinity && bytes + size <= MAX_BYTES) {
        problems.push(`${relPath} cannot be read`);
        continue;
      }
      if (!content) {
        problems.push(`larger than ${MAX_BYTES / 1024 / 1024} MB, which is refused`);
        stopped = true;
        return;
      }
      bytes += content.byteLength;
      files.set(relPath, content);
    }
  };
  await walk(dir, '');
  // Nothing changed: the same map is given back, so its digest need not be worked out again.
  const unchanged = before && !reread && files.size === before.files.size ? before.files : files;
  if (files.size) keptFolders.set(folderKey, { kept, files: unchanged });
  else keptFolders.delete(folderKey);
  return { files: unchanged, problems };
}

const digests = new WeakMap<Map<string, Buffer>, string>();

/** A digest of every file's path and content, so any change to the folder is a change to what the person approved. */
function digestOf(files: Map<string, Buffer>): string {
  const known = digests.get(files);
  if (known) return known;
  const hash = createHash('sha256');
  for (const rel of [...files.keys()].sort()) {
    // The raw bytes: decoded as text, two different programs can read the same.
    const content = files.get(rel) ?? Buffer.alloc(0);
    hash.update(`${rel}\0${content.byteLength}\0`).update(content).update('\0');
  }
  const digest = hash.digest('hex');
  digests.set(files, digest);
  return digest;
}

function jsonOf(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (text === undefined) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** The report for one plugin folder, as the list shows it. Used to read a fetched folder before it is installed. */
export async function readPluginAt(dir: string, source: 'user' | 'project', root: string): Promise<PluginReport> {
  return (await readPlugin(dir, path.basename(dir), source, root)).report;
}

async function readPlugin(dir: string, folder: string, source: 'user' | 'project', root: string): Promise<PluginRead> {
  const parts = await readPluginFiles(dir, folder, source, root, PARTS);
  return parts.servers.some((server) => 'command' in server) || parts.report.problems.some((problem) => problem.startsWith('MCP servers:')) ? readPluginFiles(dir, folder, source, root) : parts;
}

/**
 * The folders a plugin's files may name: its own folder, the project it runs in, and a data folder that stays with the plugin across
 * updates. The data folder is named by the plugin's validated name, so a name cannot walk out of Codoptic's own folder.
 */
export function pluginVariables(pluginRoot: string, projectDir: string, pluginName: string): { pluginRoot: string; projectDir: string; pluginData: string } {
  const safe = MCP_SERVER_NAME_PATTERN.test(pluginName) ? pluginName : 'invalid-plugin';
  return { pluginRoot, projectDir, pluginData: path.join(os.homedir(), '.codoptic', 'plugin-data', safe) };
}

export function substitutePluginVariables(text: string, vars: { pluginRoot: string; projectDir: string; pluginData: string }): string {
  return text
    .split('${CLAUDE_PLUGIN_ROOT}').join(vars.pluginRoot)
    .split('${CLAUDE_PROJECT_DIR}').join(vars.projectDir)
    .split('${CLAUDE_PLUGIN_DATA}').join(vars.pluginData);
}

/**
 * `${user_config.KEY}` in a plugin's text. `mode` says who reads the result:
 *  - model: a skill, command or agent. A secret is never put there; a placeholder says a secret setting is used.
 *  - hook: a hook command. Every setting is read from its environment (CLAUDE_PLUGIN_OPTION_<KEY>), so no value can become shell syntax.
 *  - server: a server's JSON file, so a value is escaped for JSON. A secret is not put in a file either; its reference is removed, and the server reads the environment.
 * A setting that is not set is left empty, never printed as its name.
 */
export function substituteUserConfig(text: string, values: Record<string, string>, secrets: Set<string>, mode: 'model' | 'hook' | 'server'): string {
  return text.replace(/\$\{user_config\.([a-z][a-z0-9_]{0,31})\}/g, (_match, key: string) => {
    const isSecret = secrets.has(key);
    if (mode === 'hook') return `"$CLAUDE_PLUGIN_OPTION_${key.toUpperCase()}"`;
    if (mode === 'server') return isSecret ? '' : JSON.stringify(values[key] ?? '').slice(1, -1);
    if (isSecret) return 'a secret setting';
    return values[key] ?? '';
  });
}

const OPTION_KEY = /^[a-z][a-z0-9_]{0,31}$/;

/** The manifest's userConfig, checked: keys, types and whether a value is secret. Anything else is left out. */
export function parseUserConfig(raw: unknown): Array<Omit<UserConfigField, 'set'>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const out: Array<Omit<UserConfigField, 'set'>> = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!OPTION_KEY.test(key) || !value || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    const type = item.type === 'number' || item.type === 'boolean' ? item.type : 'string';
    out.push({ key, title: typeof item.title === 'string' ? item.title.slice(0, 80) : key, type, sensitive: item.sensitive === true });
    if (out.length >= 16) break;
  }
  return out;
}

const optionAccount = (plugin: string, key: string) => `plugin-option:${plugin}:${key}`;

/**
 * The hook file of each approved plugin, with ${CLAUDE_PLUGIN_ROOT} and the other folder variables put in place, and the values the
 * person gave. Approval is the trust: the bytes read here are the ones the person approved, by digest.
 */
export async function approvedPluginHookFiles(root: string): Promise<Array<{ name: string; text: string; plain: Record<string, string>; secrets: Set<string>; env: Record<string, string> }>> {
  const out: Array<{ name: string; text: string; plain: Record<string, string>; secrets: Set<string>; env: Record<string, string> }> = [];
  for (const { report, dir, files } of await readPlugins(root)) {
    if (!report.approved) continue;
    const bytes = files.get('hooks/hooks.json');
    if (!bytes || bytes.byteLength > 256 * 1024 || bytes.includes(0)) continue;
    const secrets = secretKeysOf(report);
    const stored = await readOptionValues(report.name, report.userConfig.map((field) => field.key));
    const plain = Object.fromEntries(Object.entries(stored).filter((entry) => !secrets.has(entry[0])));
    out.push({
      name: report.name,
      text: substitutePluginVariables(bytes.toString('utf8'), pluginVariables(dir, root, report.name)),
      plain,
      secrets,
      env: optionEnv(stored),
    });
  }
  return out;
}

async function readOptionValues(plugin: string, keys: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (keys.length === 0) return out;
  const store = defaultTokenStore();
  for (const key of keys) {
    const value = (await store.read(optionAccount(plugin, key))).secret;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function optionEnv(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [`CLAUDE_PLUGIN_OPTION_${key.toUpperCase()}`, value]));
}

/** Stores one value the person typed for a plugin, and reads it back before reporting it stored. */
export async function setPluginOption(store: TokenStore, plugin: string, key: string, value: string): Promise<void> {
  if (!MCP_SERVER_NAME_PATTERN.test(plugin) || !OPTION_KEY.test(key)) throw new McpError('mcp_option_invalid', 'that plugin or option name is not valid');
  if (value.length > 4096 || /[\r\n\0]/.test(value)) throw new McpError('mcp_option_invalid', 'a value is too long or has a line break');
  await store.update(optionAccount(plugin, key), { secret: value });
  if ((await store.read(optionAccount(plugin, key))).secret !== value) throw new McpError('mcp_secret_failed', 'the value was not stored as written');
}

async function readPluginFiles(dir: string, folder: string, source: 'user' | 'project', root: string, only?: ReadonlySet<string>): Promise<PluginRead> {
  const { files, problems } = await readFolder(dir, only);
  const incomplete = problems.length > 0;
  const textOf = (rel: string) => files.get(rel)?.toString('utf8');
  const digest = digestOf(files);
  const manifest = jsonOf(textOf('.claude-plugin/plugin.json'));
  if (!manifest.ok) problems.push('.claude-plugin/plugin.json is not valid JSON');
  const manifestValue = manifest.ok && manifest.value && typeof manifest.value === 'object' ? (manifest.value as Record<string, unknown>) : {};
  const name = typeof manifestValue.name === 'string' && MCP_SERVER_NAME_PATTERN.test(manifestValue.name) ? manifestValue.name : folder;
  if (!MCP_SERVER_NAME_PATTERN.test(name)) problems.push(`the name "${folder.slice(0, 40)}" must be lowercase letters, digits and hyphens`);

  const pick = (pattern: RegExp) => [...files.keys()].map((rel) => pattern.exec(rel)?.[1]).filter((value): value is string => Boolean(value)).sort();
  const hooks = jsonOf(textOf('hooks/hooks.json'));
  if (!hooks.ok) problems.push('hooks/hooks.json is not valid JSON');
  const hookRoot = hooks.ok && hooks.value && typeof hooks.value === 'object' ? (hooks.value as Record<string, unknown>) : {};
  // Both the nested form ({"hooks": {"Event": [{"hooks": [...]}]}}) and the flat one name their events at one of these two levels.
  const hookTable = hookRoot.hooks && typeof hookRoot.hooks === 'object' ? (hookRoot.hooks as Record<string, unknown>) : hookRoot;
  const hookEvents = Object.keys(hookTable).filter((event) => Array.isArray(hookTable[event])).sort();

  // The values the person gave: read first, so a server file can use the plain ones. Secrets reach a server only as its environment.
  const declared = parseUserConfig(manifestValue.userConfig);
  const stored = await readOptionValues(name, declared.map((field) => field.key));
  const secretKeys = new Set(declared.filter((field) => field.sensitive).map((field) => field.key));
  const plainValues = Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !secretKeys.has(entry[0])));

  // Servers: the plugin's own .mcp.json, or the manifest's inline mcpServers. ${CLAUDE_PLUGIN_ROOT} is the folder itself.
  const inline = manifestValue.mcpServers && typeof manifestValue.mcpServers === 'object' ? JSON.stringify({ mcpServers: manifestValue.mcpServers }) : undefined;
  const mcpText = textOf('.mcp.json') ?? inline;
  const servers: McpServerSpec[] = [];
  if (mcpText !== undefined) {
    const parsed = parseMcpConfig(substituteUserConfig(substitutePluginVariables(mcpText, pluginVariables(dir, root, name)), plainValues, secretKeys, 'server'), 'plugin');
    if (!parsed.ok) problems.push(`MCP servers: ${parsed.reason}`);
    else {
      for (const spec of parsed.servers) {
        const full = `${name}-${spec.name}`;
        if (!MCP_SERVER_NAME_PATTERN.test(full)) {
          problems.push(`server ${spec.name}: the name ${full} is too long or not valid`);
          continue;
        }
        servers.push({ ...spec, name: full, scope: 'plugin' });
      }
    }
  }

  // Values the person gave are handed to this plugin's servers as CLAUDE_PLUGIN_OPTION_<KEY>.
  const userConfig: UserConfigField[] = declared.map((field) => ({ ...field, set: stored[field.key] !== undefined }));
  for (const spec of servers) {
    if (spec.transport === 'stdio') spec.env = { ...spec.env, ...optionEnv(stored) };
  }

  const approved = !incomplete && ((await isPluginApproved(root, dir, digest)) || (source === 'user' && (await isPluginApproved(EVERY_PROJECT, dir, digest))));
  return {
    dir,
    files,
    incomplete,
    report: {
      name,
      userConfig,
      source,
      digest,
      approved,
      skills: pick(/^skills\/([^/]+)\/SKILL\.md$/),
      commands: pick(/^commands\/([^/]+)\.md$/),
      agents: pick(/^agents\/([^/]+)\.md$/),
      hookEvents,
      servers: servers.map((server) => server.name),
      problems,
    },
    servers,
  };
}

/** The folders where plugins are read from. The person's own folder sits next to their mcp.json (its name is given). */
export function pluginFolders(root: string, userFile: string): Array<{ dir: string; source: 'user' | 'project' }> {
  return [
    { dir: path.join(path.dirname(userFile), 'plugins'), source: 'user' },
    { dir: path.join(root, '.claude', 'plugins'), source: 'project' },
    { dir: path.join(root, '.codoptic', 'plugins'), source: 'project' },
  ];
}

/** Every plugin in the three folders. A name listed twice keeps its first listing; the second says so. */
export async function readPlugins(root: string, userFile = USER_MCP_FILE()): Promise<PluginRead[]> {
  const out: PluginRead[] = [];
  const seen = new Set<string>();
  for (const { dir, source } of pluginFolders(root, userFile)) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const read = await readPlugin(path.join(dir, entry.name), entry.name, source, root);
      if (seen.has(read.report.name)) {
        read.report.problems.push('another plugin with this name is listed first, so this one is not used');
        out.push({ ...read, report: { ...read.report, approved: false }, servers: [] });
        continue;
      }
      seen.add(read.report.name);
      out.push(read);
    }
  }
  return out;
}

/** The servers of approved plugins only. Unapproved plugins contribute nothing to a run. */
export async function loadPluginServers(root: string, userFile?: string): Promise<{ servers: McpServerSpec[]; findings: string[] }> {
  const servers: McpServerSpec[] = [];
  const findings: string[] = [];
  for (const read of await readPlugins(root, userFile)) {
    for (const problem of read.report.problems) findings.push(`plugin ${read.report.name}: ${problem}`);
    if (read.report.approved) servers.push(...read.servers);
  }
  return { servers, findings };
}

/**
 * The person approves a plugin at the digest they were shown. If the folder changed since, the approval is refused and the plugin is
 * shown again. Approving also approves each of its servers at their current fingerprint, which the run checks on start.
 */
export async function approvePlugin(root: string, name: string, shownDigest: string, userFile?: string): Promise<{ ok: true } | { ok: false; code: string; reason: string }> {
  const read = (await readPlugins(root, userFile)).find((item) => item.report.name === name);
  if (!read) return { ok: false, code: 'plugin_missing', reason: `No plugin named ${name} is in the plugin folders.` };
  if (read.report.digest !== shownDigest) return { ok: false, code: 'plugin_changed', reason: `${name} changed since it was shown. Look at it again before approving.` };
  if (read.incomplete || read.report.problems.some((problem) => problem.includes('not valid JSON'))) {
    return { ok: false, code: 'plugin_invalid', reason: `${name} has a file that cannot be read. Fix it before approving.` };
  }
  // Its text (skills, commands, agents) is then used in every project; a server it starts is still approved for each one.
  await grantPluginApproval(read.report.source === 'user' ? EVERY_PROJECT : root, read.dir, read.report.digest);
  for (const server of read.servers) await grantMcpServerApproval(root, server.name, mcpServerFingerprint(server));
  return { ok: true };
}

export async function revokePlugin(root: string, name: string, userFile?: string): Promise<{ ok: true } | { ok: false; code: string; reason: string }> {
  const read = (await readPlugins(root, userFile)).find((item) => item.report.name === name);
  if (!read) return { ok: false, code: 'plugin_missing', reason: `No plugin named ${name} is in the plugin folders.` };
  await revokePluginApproval(root, read.dir);
  if (read.report.source === 'user') await revokePluginApproval(EVERY_PROJECT, read.dir);
  for (const server of read.servers) await revokeMcpServerApproval(root, server.name);
  return { ok: true };
}

export interface PluginText {
  /** As it is called: the plugin's name, a colon and its own, as in Claude, so two plugins never take each other's names. */
  name: string;
  text: string;
  path: string;
  source: 'user' | 'project';
}

function secretKeysOf(report: PluginReport): Set<string> {
  return new Set(report.userConfig.filter((field) => field.sensitive).map((field) => field.key));
}

/** The plain values the person gave a plugin. A secret value is never among them. */
async function plainValuesFor(report: PluginReport): Promise<Record<string, string>> {
  const secrets = secretKeysOf(report);
  const stored = await readOptionValues(report.name, report.userConfig.map((field) => field.key));
  return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !secrets.has(entry[0])));
}

/**
 * The skills, commands or agents of approved plugins, from the bytes that were approved. `${CLAUDE_PLUGIN_ROOT}` becomes the
 * plugin's folder. `besideFolder` is one of Codoptic's own folders (~/.codoptic/skills and so on); the plugins sit next to it.
 */
export async function approvedPluginTexts(root: string, besideFolder: string, kind: 'skills' | 'commands' | 'agents'): Promise<PluginText[]> {
  const pattern = kind === 'skills' ? /^skills\/([a-z][a-z0-9-]*)\/SKILL\.md$/ : new RegExp(`^${kind}/([a-z][a-z0-9-]*)\\.md$`);
  const out: PluginText[] = [];
  for (const { report, dir, files } of await readPlugins(root, path.join(path.dirname(besideFolder), 'mcp.json'))) {
    if (!report.approved) continue;
    const plain = await plainValuesFor(report);
    for (const [rel, bytes] of files) {
      const own = pattern.exec(rel)?.[1];
      if (!own || bytes.byteLength > 64 * 1024 || bytes.includes(0)) continue;
      const text = substituteUserConfig(substitutePluginVariables(bytes.toString('utf8'), pluginVariables(dir, root, report.name)), plain, secretKeysOf(report), 'model');
      out.push({ name: `${report.name}:${own}`, text, path: path.join(dir, rel), source: report.source });
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}
