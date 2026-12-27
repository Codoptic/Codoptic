import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpError } from './errors';
import { MCP_SERVER_NAME_PATTERN } from '../mcpApproval';
import { readPluginAt, type PluginReport } from './plugins';

/**
 * A plugin from a git address, pinned to one commit. The fetch is shallow, into a staging folder, with hooks and submodules off.
 * Nothing in the fetched folder runs: it is read like any plugin, and its digest is approved by the person as usual. An update is
 * fetched the same way to another staging folder, and the difference is shown before anything is replaced.
 */

const COMMIT = /^[0-9a-f]{40}$/;
const FETCH_TIMEOUT_MS = 120_000;

export function pluginSourcesDir(): string {
  return path.join(os.homedir(), '.codoptic', 'plugin-sources');
}

export interface PluginSource {
  url: string;
  commit: string;
  /** The branch or tag the person named, if any: an update looks that up again. */
  ref?: string;
  /** For a marketplace entry: the folder of the repository the plugin is in. */
  source?: string;
}

/** The address and commit a plugin was installed from. Stored beside the plugins, never inside a plugin's folder (its digest covers that). */
export async function readPluginSource(name: string, sourcesDir = pluginSourcesDir()): Promise<PluginSource | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(sourcesDir, `${name}.json`), 'utf8')) as Partial<PluginSource>;
    if (typeof parsed.url !== 'string' || typeof parsed.commit !== 'string') return null;
    return {
      url: parsed.url,
      commit: parsed.commit,
      ...(typeof parsed.ref === 'string' ? { ref: parsed.ref } : {}),
      ...(typeof parsed.source === 'string' ? { source: parsed.source } : {}),
    };
  } catch {
    return null;
  }
}

async function writePluginSource(name: string, source: PluginSource, sourcesDir: string): Promise<void> {
  await fs.mkdir(sourcesDir, { recursive: true, mode: 0o700 });
  const temp = path.join(sourcesDir, `${name}.json.${process.pid}.tmp`);
  await fs.writeFile(temp, JSON.stringify(source), { mode: 0o600 });
  await fs.rename(temp, path.join(sourcesDir, `${name}.json`));
}

/** A https address with no user name or password in it. Local paths are allowed only by the tests, which pass `allowLocal`. */
export function addressProblem(url: string, allowLocal = false): string | null {
  if (allowLocal && path.isAbsolute(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'the address is not a valid URL';
  }
  if (parsed.protocol !== 'https:') return 'only https addresses are accepted for a plugin';
  if (parsed.username || parsed.password) return 'the address must not carry a user name or password';
  return null;
}

function git(args: string[], cwd: string, allowLocal = false): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      // Hooks off, no prompts. The local-file transport is off except in the tests. Submodules are never fetched.
      ['-c', 'core.hooksPath=/dev/null', '-c', `protocol.file.allow=${allowLocal ? 'always' : 'never'}`, '-c', 'submodule.recurse=false', ...args],
      { cwd, timeout: FETCH_TIMEOUT_MS, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.homedir(), GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' } as unknown as NodeJS.ProcessEnv },
      (error) => (error ? reject(new McpError('mcp_plugin_fetch_failed', 'the plugin could not be fetched at that commit')) : resolve()),
    );
  });
}

/** Fetches one commit into a fresh folder under `parent`, without its git history. */
export async function fetchPinned(url: string, commit: string, parent: string, allowLocal = false): Promise<string> {
  const problem = addressProblem(url, allowLocal);
  if (problem) throw new McpError('mcp_plugin_address', problem);
  if (!COMMIT.test(commit)) throw new McpError('mcp_plugin_commit', 'the commit must be the full 40-character id');
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const staged = await fs.mkdtemp(path.join(parent, '.staging-'));
  try {
    await git(['init', '-q'], staged, allowLocal);
    await git(['fetch', '--depth', '1', '--no-tags', '--no-recurse-submodules', '--quiet', url, commit], staged, allowLocal);
    await git(['checkout', '-q', '--detach', 'FETCH_HEAD'], staged, allowLocal);
    const head = await new Promise<string>((resolve, reject) =>
      execFile('git', ['-c', 'core.hooksPath=/dev/null', 'rev-parse', 'HEAD'], { cwd: staged }, (error, out) => (error ? reject(error) : resolve(String(out).trim()))),
    );
    if (head !== commit) throw new McpError('mcp_plugin_commit', 'the fetched commit is not the one asked for');
    await fs.rm(path.join(staged, '.git'), { recursive: true, force: true });
    return staged;
  } catch (error) {
    await fs.rm(staged, { recursive: true, force: true });
    throw error instanceof McpError ? error : new McpError('mcp_plugin_fetch_failed', 'the plugin could not be fetched at that commit');
  }
}

/** What a plugin brings, as the report lists it, read from a staged folder. */
export async function reportOfStaged(dir: string, root: string): Promise<PluginReport> {
  return readPluginAt(dir, 'user', root);
}

/** The difference between two reports: what the update adds or removes. Empty lists mean nothing changed in that part. */
export function reportDifference(before: PluginReport | null, after: PluginReport): Record<'skills' | 'commands' | 'agents' | 'servers' | 'hookEvents', { added: string[]; removed: string[] }> & { digestChanged: boolean } {
  const diff = (key: 'skills' | 'commands' | 'agents' | 'servers' | 'hookEvents') => {
    const old = new Set(before?.[key] ?? []);
    const next = new Set(after[key]);
    return { added: [...next].filter((item) => !old.has(item)), removed: [...old].filter((item) => !next.has(item)) };
  };
  return { skills: diff('skills'), commands: diff('commands'), agents: diff('agents'), servers: diff('servers'), hookEvents: diff('hookEvents'), digestChanged: before?.digest !== after.digest };
}

/** Installs a fetched folder as a plugin, and records its source. Refuses a name that is already installed: an update replaces it. */
export async function installStaged(staged: string, pluginsDir: string, source: PluginSource, sourcesDir = pluginSourcesDir()): Promise<string> {
  // The name comes only from the manifest: a missing or invalid one is refused, never replaced by the staging folder's name.
  const name = await manifestName(staged);
  if (!name) {
    await fs.rm(staged, { recursive: true, force: true });
    throw new McpError('mcp_plugin_invalid', 'the plugin has no valid name in its manifest (.claude-plugin/plugin.json): lowercase letters, digits and hyphens');
  }
  const target = path.join(pluginsDir, name);
  if (await fs.stat(target).then(() => true, () => false)) {
    await fs.rm(staged, { recursive: true, force: true });
    throw new McpError('mcp_plugin_exists', `a plugin called ${name} is already installed; check it for an update instead`);
  }
  await fs.mkdir(pluginsDir, { recursive: true, mode: 0o700 });
  await fs.rename(staged, target);
  await writePluginSource(name, source, sourcesDir);
  return name;
}

/** The commits and listed plugins of a marketplace (`.claude-plugin/marketplace.json` at the pinned commit). Only plain folder sources are listed. */
export async function listMarketplace(url: string, commit: string, parent: string, allowLocal = false): Promise<Array<{ name: string; description: string; source: string }>> {
  const staged = await fetchPinned(url, commit, parent, allowLocal);
  try {
    const raw = JSON.parse(await fs.readFile(path.join(staged, '.claude-plugin', 'marketplace.json'), 'utf8')) as { plugins?: unknown };
    const plugins = Array.isArray(raw.plugins) ? raw.plugins : [];
    return plugins.slice(0, 100).flatMap((item) => {
      const entry = (item ?? {}) as { name?: unknown; description?: unknown; source?: unknown };
      if (typeof entry.name !== 'string' || typeof entry.source !== 'string' || !entry.source.startsWith('./')) return [];
      return [{ name: entry.name.slice(0, 64), description: typeof entry.description === 'string' ? entry.description.slice(0, 200) : '', source: entry.source.slice(0, 200) }];
    });
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}

/** Fetches an update to an installed plugin and returns what it changes. Nothing is replaced yet. */
export async function checkUpdate(name: string, url: string, commit: string, pluginsDir: string, parent: string, allowLocal = false, source?: string): Promise<{ staged: string; diff: ReturnType<typeof reportDifference>; warnings: string[] }> {
  const current = path.join(pluginsDir, name);
  const before = await readPluginAt(current, 'user', path.dirname(pluginsDir)).catch(() => null);
  const staged = source ? await takeSubfolder(url, commit, source, parent, allowLocal) : await fetchPinned(url, commit, parent, allowLocal);
  const after = await reportOfStaged(staged, path.dirname(pluginsDir));
  if (!(await manifestName(staged))) {
    await fs.rm(staged, { recursive: true, force: true });
    throw new McpError('mcp_plugin_invalid', 'the update has no valid name in its manifest');
  }
  if (after.name !== name) {
    await fs.rm(staged, { recursive: true, force: true });
    throw new McpError('mcp_plugin_invalid', 'the update is a different plugin');
  }
  return { staged, diff: reportDifference(before, after), warnings: warningsOf(after) };
}

/** Puts a checked update in place of the installed plugin, and records the new commit. Its digest changes, so it must be approved again. */
export async function applyUpdate(staged: string, pluginsDir: string, name: string, source: PluginSource, sourcesDir = pluginSourcesDir()): Promise<void> {
  const target = path.join(pluginsDir, name);
  // The old folder moves aside first. If the new one cannot be put in place, the old one goes back; only then is the old one removed.
  const aside = `${target}.old-${process.pid}-${Date.now()}`;
  const hadOld = await fs.stat(target).then(() => true, () => false);
  if (hadOld) await fs.rename(target, aside);
  try {
    await fs.rename(staged, target);
  } catch (error) {
    if (hadOld) await fs.rename(aside, target).catch(() => undefined);
    throw error;
  }
  if (hadOld) await fs.rm(aside, { recursive: true, force: true });
  await writePluginSource(name, source, sourcesDir);
}

/** The name in the manifest, when it is a valid one; anything else is null. */
export async function manifestName(dir: string): Promise<string | null> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')) as { name?: unknown };
    return typeof raw.name === 'string' && MCP_SERVER_NAME_PATTERN.test(raw.name) ? raw.name : null;
  } catch {
    return null;
  }
}

const REF = /^[A-Za-z0-9._\/-]{1,120}$/;

/**
 * Resolves a branch, tag or HEAD of an address to one commit, with `git ls-remote` and the same address rule and flags as the fetch.
 * An annotated tag resolves to the commit it points at. A ref that is not listed is refused.
 */
export function resolveRef(url: string, ref: string | undefined, allowLocal = false): Promise<string> {
  const problem = addressProblem(url, allowLocal);
  if (problem) return Promise.reject(new McpError('mcp_plugin_address', problem));
  const wanted = (ref ?? '').trim();
  if (wanted && (!REF.test(wanted) || wanted.startsWith('-') || wanted.includes('..'))) {
    return Promise.reject(new McpError('mcp_plugin_ref', 'the branch or tag name has characters that are not allowed'));
  }
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      // No pattern: a pattern would hide the peeled line (`refs/tags/x^{}`) an annotated tag needs. Matching happens here.
      ['-c', 'protocol.file.allow=' + (allowLocal ? 'always' : 'never'), 'ls-remote', '--', url],
      { timeout: FETCH_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.homedir(), GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' } as unknown as NodeJS.ProcessEnv },
      (error, out) => {
        if (error) return reject(new McpError('mcp_plugin_fetch_failed', 'the address could not be read'));
        const rows = String(out).split('\n').filter(Boolean).map((line) => line.split('\t'));
        const pick = (name: string) => rows.find((row) => row[1] === name)?.[0];
        const candidates = wanted
          ? [pick(`refs/tags/${wanted}^{}`), pick(`refs/heads/${wanted}`), pick(`refs/tags/${wanted}`), rows.find((row) => row[0] === wanted)?.[0]]
          : [pick('HEAD')];
        const commit = candidates.find((sha) => sha && COMMIT.test(sha));
        if (!commit) return reject(new McpError('mcp_plugin_ref', wanted ? `the address has no branch or tag called ${wanted}` : 'the address has no HEAD'));
        resolve(commit);
      },
    );
  });
}

export interface PluginPreview {
  name: string;
  commit: string;
  skills: string[];
  commands: string[];
  agents: string[];
  servers: string[];
  hookEvents: string[];
  /** Plain warnings: hooks and servers run programs on this computer once the plugin is approved. */
  warnings: string[];
}

export function warningsOf(report: { hookEvents: string[]; servers: string[] }): string[] {
  const out: string[] = [];
  if (report.hookEvents.length > 0) out.push(`It has hooks (${report.hookEvents.join(', ')}). They run commands on this computer once you approve it.`);
  if (report.servers.length > 0) out.push(`It starts tool servers (${report.servers.join(', ')}). They run programs on this computer once you approve it.`);
  return out;
}

/** What a commit brings, read from a fetch that is removed again: nothing from it runs. */
export async function previewCommit(url: string, commit: string, parent: string, allowLocal = false): Promise<PluginPreview> {
  const staged = await fetchPinned(url, commit, parent, allowLocal);
  try {
    const report = await reportOfStaged(staged, parent);
    if (!(await manifestName(staged))) throw new McpError('mcp_plugin_invalid', 'the plugin has no valid name in its manifest (.claude-plugin/plugin.json)');
    return { name: report.name, commit, skills: report.skills, commands: report.commands, agents: report.agents, servers: report.servers, hookEvents: report.hookEvents, warnings: warningsOf(report) };
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}

/**
 * A marketplace entry: fetches the pinned commit and takes out one folder of it (its `source`, such as `./plugins/lint`) as its own
 * staged plugin. A source that leaves the repository, or is absolute, is refused. The rest of the fetch is removed.
 */
export async function takeSubfolder(url: string, commit: string, source: string, parent: string, allowLocal = false): Promise<string> {
  const segments = source.replace(/^\.\//, '').split('/');
  if (!source.startsWith('./') || segments.some((part) => part === '..' || part === '' || part.includes('\\'))) {
    throw new McpError('mcp_plugin_address', 'the marketplace source must be a folder inside its repository, such as ./plugins/name');
  }
  const staged = await fetchPinned(url, commit, parent, allowLocal);
  const inner = path.join(staged, ...segments);
  if (!inner.startsWith(staged + path.sep)) {
    await fs.rm(staged, { recursive: true, force: true });
    throw new McpError('mcp_plugin_address', 'the marketplace source leaves its repository');
  }
  // A link on the way could lead out of the fetch, and the folder is moved from here: only one that is really inside it is taken.
  const inside = await fs.realpath(inner).then(async (real) => real === path.join(await fs.realpath(staged), ...segments), () => false);
  const isFolder = inside && (await fs.lstat(inner)).isDirectory();
  if (!isFolder) {
    await fs.rm(staged, { recursive: true, force: true });
    throw new McpError('mcp_plugin_invalid', 'the marketplace names a folder the repository does not have');
  }
  const own = await fs.mkdtemp(path.join(parent, '.staging-sub-'));
  await fs.rm(own, { recursive: true, force: true });
  await fs.rename(inner, own);
  await fs.rm(staged, { recursive: true, force: true });
  return own;
}
