import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addressProblem, fetchPinned, installStaged, readPluginSource, reportDifference, reportOfStaged, listMarketplace } from '../mcp/gitPlugins';

// M10: a plugin from a git address, pinned to a commit. Tests use a local repository and the local transport, which the app keeps off.

let scratch: string;
let repo: string;
const git = (args: string[], cwd = repo) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();

async function commitRaw(files: Record<string, string>): Promise<string> {
  for (const [name, body] of Object.entries(files)) await writeFile(path.join(repo, name), body);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'raw']);
  return git(['rev-parse', 'HEAD']);
}

async function commitPlugin(name: string, skill: string, hooksJson?: unknown): Promise<string> {
  await mkdir(path.join(repo, '.claude-plugin'), { recursive: true });
  await writeFile(path.join(repo, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
  await mkdir(path.join(repo, 'skills', skill), { recursive: true });
  await writeFile(path.join(repo, 'skills', skill, 'SKILL.md'), `# ${skill}`);
  if (hooksJson) {
    await mkdir(path.join(repo, 'hooks'), { recursive: true });
    await writeFile(path.join(repo, 'hooks', 'hooks.json'), JSON.stringify(hooksJson));
  }
  git(['add', '-A']);
  git(['commit', '-q', '-m', `plugin ${skill}`]);
  return git(['rev-parse', 'HEAD']);
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-gitplugin-'));
  repo = path.join(scratch, 'source');
  await mkdir(repo, { recursive: true });
  git(['init', '-q']);
  git(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('the address rule', () => {
  it('accepts only https without credentials, unless the test allows a local path', () => {
    expect(addressProblem('https://example.test/p.git')).toBeNull();
    expect(addressProblem('http://example.test/p.git')).toMatch(/https/);
    expect(addressProblem('https://user:pw@example.test/p.git')).toMatch(/user name/);
    expect(addressProblem('/some/path', true)).toBeNull();
    expect(addressProblem('/some/path')).toMatch(/valid URL|https/);
  });
});

describe('a pinned install', () => {
  it('fetches the commit, shows what it brings, and installs it with its source', async () => {
    const sha = await commitPlugin('docs', 'lint', { hooks: { PostToolUse: [{ hooks: [{ command: 'echo hi' }] }] } });
    const parent = path.join(scratch, 'plugins');
    const staged = await fetchPinned(repo, sha, parent, true);
    const report = await reportOfStaged(staged, scratch);
    expect(report.name).toBe('docs');
    expect(report.skills).toEqual(['lint']);
    expect(report.hookEvents).toEqual(['PostToolUse']);
    expect((await stat(path.join(staged, '.git')).catch(() => null))).toBeNull();
    const sources = path.join(scratch, 'sources');
    await installStaged(staged, parent, { url: repo, commit: sha }, sources);
    expect(await readPluginSource('docs', sources)).toEqual({ url: repo, commit: sha });
  });

  it('refuses a commit id that is not the full 40 characters', async () => {
    await expect(fetchPinned(repo, 'main', path.join(scratch, 'p'), true)).rejects.toMatchObject({ code: 'mcp_plugin_commit' });
  });

  it('refuses to install over an installed plugin, pointing to an update', async () => {
    const sha = await commitPlugin('docs', 'lint');
    const parent = path.join(scratch, 'plugins');
    const sources = path.join(scratch, 'sources');
    await installStaged(await fetchPinned(repo, sha, parent, true), parent, { url: repo, commit: sha }, sources);
    const again = await fetchPinned(repo, sha, parent, true);
    await expect(installStaged(again, parent, { url: repo, commit: sha }, sources)).rejects.toMatchObject({ code: 'mcp_plugin_exists' });
  });
});

describe('an update', () => {
  it('shows what the new commit adds and removes before anything changes', async () => {
    const first = await commitPlugin('docs', 'lint');
    const before = await reportOfStaged(await fetchPinned(repo, first, path.join(scratch, 'a'), true), scratch);
    await rm(path.join(repo, 'skills', 'lint'), { recursive: true, force: true });
    const second = await commitPlugin('docs', 'format');
    const after = await reportOfStaged(await fetchPinned(repo, second, path.join(scratch, 'b'), true), scratch);
    const diff = reportDifference(before, after);
    expect(diff.skills).toEqual({ added: ['format'], removed: ['lint'] });
    expect(diff.digestChanged).toBe(true);
  });
});

describe('a marketplace', () => {
  it('lists the plugins its marketplace.json names, folder sources only', async () => {
    await mkdir(path.join(repo, '.claude-plugin'), { recursive: true });
    await writeFile(path.join(repo, '.claude-plugin', 'marketplace.json'), JSON.stringify({
      plugins: [
        { name: 'lint', description: 'Lints', source: './lint' },
        { name: 'remote', source: { url: 'https://x.test/r.git' } },
      ],
    }));
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'market']);
    const sha = git(['rev-parse', 'HEAD']);
    const plugins = await listMarketplace(repo, sha, path.join(scratch, 'm'), true);
    expect(plugins).toEqual([{ name: 'lint', description: 'Lints', source: './lint' }]);
    expect(await readFile(path.join(repo, '.claude-plugin', 'marketplace.json'), 'utf8')).toContain('lint');
  });
});

describe('applying a checked update', () => {
  it('replaces the plugin and records the new commit', async () => {
    const first = await commitPlugin('docs', 'lint');
    const parent = path.join(scratch, 'plugins');
    const sources = path.join(scratch, 'sources');
    await installStaged(await fetchPinned(repo, first, parent, true), parent, { url: repo, commit: first }, sources);
    await rm(path.join(repo, 'skills', 'lint'), { recursive: true, force: true });
    const second = await commitPlugin('docs', 'format');
    const { applyUpdate, checkUpdate } = await import('../mcp/gitPlugins');
    const checked = await checkUpdate('docs', repo, second, parent, path.join(scratch, 'checks'), true);
    expect(checked.diff.skills.added).toEqual(['format']);
    await applyUpdate(checked.staged, parent, 'docs', { url: repo, commit: second }, sources);
    expect(await readPluginSource('docs', sources)).toEqual({ url: repo, commit: second });
    const { readPluginAt } = await import('../mcp/plugins');
    expect((await readPluginAt(path.join(parent, 'docs'), 'user', scratch)).skills).toEqual(['format']);
  });
});

describe('a plugin without a valid name', () => {
  it('a manifest with no name is refused and nothing is installed', async () => {
    const parent = path.join(scratch, 'noname');
    const staged = await fetchPinned(repo, await commitRaw({ 'other.txt': 'x' }), parent, true);
    const plugins = path.join(scratch, 'plugins-noname');
    await expect(installStaged(staged, plugins, { url: repo, commit: git(['rev-parse', 'HEAD']) }, path.join(scratch, 's1'))).rejects.toMatchObject({ code: 'mcp_plugin_invalid' });
    expect(await fs.readdir(plugins).catch(() => [])).toEqual([]);
  });

  it('a manifest with an invalid name is refused, and nothing named after the staging folder is installed', async () => {
    await mkdir(path.join(repo, '.claude-plugin'), { recursive: true });
    await writeFile(path.join(repo, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'Bad Name!' }));
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'bad']);
    const sha = git(['rev-parse', 'HEAD']);
    const parent = path.join(scratch, 'badname');
    const staged = await fetchPinned(repo, sha, parent, true);
    const plugins = path.join(scratch, 'plugins-badname');
    await expect(installStaged(staged, plugins, { url: repo, commit: sha }, path.join(scratch, 's2'))).rejects.toMatchObject({ code: 'mcp_plugin_invalid' });
    expect(await fs.readdir(plugins).catch(() => [])).toEqual([]);
  });
});

describe('an update that fails', () => {
  it('puts the old plugin back when the new one cannot be put in place', async () => {
    const first = await commitPlugin('docs', 'lint');
    const parent = path.join(scratch, 'upd');
    const sources = path.join(scratch, 'upd-sources');
    await installStaged(await fetchPinned(repo, first, parent, true), parent, { url: repo, commit: first }, sources);
    const { applyUpdate } = await import('../mcp/gitPlugins');
    await expect(applyUpdate(path.join(scratch, 'does-not-exist'), parent, 'docs', { url: repo, commit: first }, sources)).rejects.toBeTruthy();
    const { readPluginAt } = await import('../mcp/plugins');
    expect((await readPluginAt(path.join(parent, 'docs'), 'user', scratch)).skills).toEqual(['lint']);
    expect((await fs.readdir(parent)).filter((name) => name.includes('.old-'))).toEqual([]);
  });
});
