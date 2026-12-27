import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { previewCommit, resolveRef } from '../mcp/gitPlugins';

// F: a person gives an address and an optional branch or tag; the commit is resolved with ls-remote, then previewed.

let scratch: string;
let repo: string;
const git = (args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' }).trim();

async function commitManifest(name: string, extra?: Record<string, unknown>): Promise<string> {
  await mkdir(path.join(repo, '.claude-plugin'), { recursive: true });
  await writeFile(path.join(repo, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
  if (extra) {
    await mkdir(path.join(repo, 'hooks'), { recursive: true });
    await writeFile(path.join(repo, 'hooks', 'hooks.json'), JSON.stringify(extra));
  }
  git(['add', '-A']);
  git(['commit', '-q', '-m', name]);
  return git(['rev-parse', 'HEAD']);
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-resolve-'));
  repo = path.join(scratch, 'source');
  await mkdir(repo, { recursive: true });
  git(['init', '-q', '-b', 'main']);
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('resolving a branch or tag to one commit', () => {
  it('HEAD, a branch and an annotated tag each resolve to the commit they name', async () => {
    const first = await commitManifest('docs');
    git(['tag', '-a', 'v1', '-m', 'release']);
    const second = await commitManifest('docs2');
    expect(await resolveRef(repo, undefined, true)).toBe(second);
    expect(await resolveRef(repo, 'main', true)).toBe(second);
    expect(await resolveRef(repo, 'v1', true)).toBe(first);
  });

  it('a name that does not exist is refused', async () => {
    await commitManifest('docs');
    await expect(resolveRef(repo, 'nope', true)).rejects.toMatchObject({ code: 'mcp_plugin_ref' });
  });

  it('a ref that looks like an option is refused before git sees it', async () => {
    await commitManifest('docs');
    await expect(resolveRef(repo, '--upload-pack=touch x', true)).rejects.toMatchObject({ code: 'mcp_plugin_ref' });
  });
});

describe('the preview before install', () => {
  it('shows the name, the commit and warnings for hooks', async () => {
    const sha = await commitManifest('docs', { hooks: { PostToolUse: [{ hooks: [{ command: 'echo hi' }] }] } });
    const preview = await previewCommit(repo, sha, path.join(scratch, 'pv'), true);
    expect(preview).toMatchObject({ name: 'docs', commit: sha, hookEvents: ['PostToolUse'] });
    expect(preview.warnings.join(' ')).toMatch(/hooks.*run commands/);
  });

  it('a plugin with no hooks or servers has no warnings', async () => {
    const sha = await commitManifest('plain');
    expect((await previewCommit(repo, sha, path.join(scratch, 'pv2'), true)).warnings).toEqual([]);
  });
});

describe('a marketplace entry is one folder of the repository', () => {
  it('takes the named folder out as its own plugin', async () => {
    await mkdir(path.join(repo, 'plugins', 'lint', '.claude-plugin'), { recursive: true });
    await writeFile(path.join(repo, 'plugins', 'lint', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'lint' }));
    git(['add', '-A']);
    git(['commit', '-q', '-m', 'm']);
    const sha = git(['rev-parse', 'HEAD']);
    const { takeSubfolder } = await import('../mcp/gitPlugins');
    const folder = await takeSubfolder(repo, sha, './plugins/lint', path.join(scratch, 'sub'), true);
    expect(await readFile(path.join(folder, '.claude-plugin', 'plugin.json'), 'utf8')).toContain('lint');
  });

  it('refuses a folder reached through a link: a folder of this computer is never moved', async () => {
    const own = path.join(scratch, 'own-folder');
    await mkdir(path.join(own, 'inner'), { recursive: true });
    await writeFile(path.join(own, 'inner', 'keep.txt'), 'mine');
    await symlink(own, path.join(repo, 'plugins'));
    const commit = await commitManifest('market');
    const { takeSubfolder } = await import('../mcp/gitPlugins');
    for (const source of ['./plugins/inner', './plugins']) await expect(takeSubfolder(repo, commit, source, path.join(scratch, 'staging'), true)).rejects.toMatchObject({ code: 'mcp_plugin_invalid' });
    expect(await readFile(path.join(own, 'inner', 'keep.txt'), 'utf8')).toBe('mine');
  });

  it('refuses a source that leaves the repository', async () => {
    const sha = await commitManifest('docs');
    const { takeSubfolder } = await import('../mcp/gitPlugins');
    await expect(takeSubfolder(repo, sha, '../outside', path.join(scratch, 'sub2'), true)).rejects.toMatchObject({ code: 'mcp_plugin_address' });
    await expect(takeSubfolder(repo, sha, '/etc', path.join(scratch, 'sub3'), true)).rejects.toMatchObject({ code: 'mcp_plugin_address' });
  });
});
