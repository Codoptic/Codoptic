import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mcpServerFingerprint, MCP_SERVER_NAME_PATTERN } from '../mcpApproval';
import { EVERY_PROJECT, grantMcpServerApproval, grantPluginApproval, isPluginApproved, revokeMcpServerApproval, revokePluginApproval } from '../workspaceTrust';
import { parseMcpConfig, type McpServerSpec } from './configFile';

/**
 * Claude-format plugins, read as data (plugins study section 5). A plugin is a folder with skills, commands, agents, hooks and MCP
 * servers. Codoptic reads only three places: the person's ~/.codoptic/plugins (next to their mcp.json), and a project's
 * .claude/plugins and .codoptic/plugins. Nothing in it is used until the person approved this folder's exact files: a changed file
 * asks again. What is read, hashed and approved is what Codoptic uses (PARTS). A plugin that starts a program of its own is read
 * whole, since that program can load any file beside it. A part that cannot be read (a symlink, too many files or bytes) refuses it.
 */

const MAX_FILES = 2_000;
const MAX_BYTES = 20 * 1024 * 1024;

export interface PluginReport {
  name: string;
  source: 'user' | 'project';
  digest: string;
  approved: boolean;
  skills: string[];
  commands: string[];
  agents: string[];
  /** The hook events the plugin names. Its hooks are read, but not run by this build. */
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

async function readFolder(dir: string, only?: ReadonlySet<string>): Promise<{ files: Map<string, Buffer>; problems: string[] }> {
  const files = new Map<string, Buffer>();
  const problems: string[] = [];
  let bytes = 0;
  let stopped = false;
  const walk = async (current: string, rel: string): Promise<void> => {
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => null);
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
      const size = (await fs.lstat(abs).catch(() => null))?.size ?? Infinity;
      const content = bytes + size > MAX_BYTES ? null : await fs.readFile(abs).catch(() => null);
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
  return { files, problems };
}

/** A digest of every file's path and content, so any change to the folder is a change to what the person approved. */
function digestOf(files: Map<string, Buffer>): string {
  const hash = createHash('sha256');
  for (const rel of [...files.keys()].sort()) {
    // The raw bytes: decoded as text, two different programs can read the same.
    const content = files.get(rel) ?? Buffer.alloc(0);
    hash.update(`${rel}\0${content.byteLength}\0`).update(content).update('\0');
  }
  return hash.digest('hex');
}

function jsonOf(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (text === undefined) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

async function readPlugin(dir: string, folder: string, source: 'user' | 'project', root: string): Promise<PluginRead> {
  const parts = await readPluginFiles(dir, folder, source, root, PARTS);
  return parts.servers.some((server) => 'command' in server) || parts.report.problems.some((problem) => problem.startsWith('MCP servers:')) ? readPluginFiles(dir, folder, source, root) : parts;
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

  // Servers: the plugin's own .mcp.json, or the manifest's inline mcpServers. ${CLAUDE_PLUGIN_ROOT} is the folder itself.
  const inline = manifestValue.mcpServers && typeof manifestValue.mcpServers === 'object' ? JSON.stringify({ mcpServers: manifestValue.mcpServers }) : undefined;
  const mcpText = textOf('.mcp.json') ?? inline;
  const servers: McpServerSpec[] = [];
  if (mcpText !== undefined) {
    const parsed = parseMcpConfig(mcpText.split('${CLAUDE_PLUGIN_ROOT}').join(dir), 'plugin');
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

  const approved = !incomplete && ((await isPluginApproved(root, dir, digest)) || (source === 'user' && (await isPluginApproved(EVERY_PROJECT, dir, digest))));
  return {
    dir,
    files,
    incomplete,
    report: {
      name,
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
export async function readPlugins(root: string, userFile = path.join(os.homedir(), '.codoptic', 'mcp.json')): Promise<PluginRead[]> {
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
  /** As it is called in Codoptic: the plugin's name first, so two plugins never take each other's names. */
  name: string;
  text: string;
  path: string;
  source: 'user' | 'project';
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
    for (const [rel, bytes] of files) {
      const own = pattern.exec(rel)?.[1];
      if (!own || bytes.byteLength > 64 * 1024 || bytes.includes(0)) continue;
      const name = own === report.name || own.startsWith(`${report.name}-`) ? own : `${report.name}-${own}`;
      if (name.length > 64) continue;
      out.push({ name, text: bytes.toString('utf8').split('${CLAUDE_PLUGIN_ROOT}').join(dir), path: path.join(dir, rel), source: report.source });
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}
