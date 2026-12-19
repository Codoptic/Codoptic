import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureAgentStateExcluded } from '../localGitExclude';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'git-exclude-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('ensureAgentStateExcluded', () => {
  it('adds the agent folders to .git/info/exclude once and keeps existing lines', async () => {
    await mkdir(path.join(root, '.git', 'info'), { recursive: true });
    await writeFile(path.join(root, '.git', 'info', 'exclude'), '*.log', 'utf8');
    expect(await ensureAgentStateExcluded(root)).toBe(true);
    expect(await ensureAgentStateExcluded(root)).toBe(false);
    const text = await readFile(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(text).toContain('*.log');
    expect(text.match(/^\.agent\/plan-threads\/$/gm)).toHaveLength(1);
    expect(text).toContain('.codoptic-cache/');
  });

  it('excludes plan threads but never the plans folder (audit PL-4)', async () => {
    await mkdir(path.join(root, '.git', 'info'), { recursive: true });
    await ensureAgentStateExcluded(root);
    const text = await readFile(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    expect(text).toContain('.agent/plan-threads/');
    expect(text.split(/\r?\n/)).not.toContain('.agent/');
    expect(text.split(/\r?\n/)).not.toContain('.agent/plans/');
  });

  it('migrates the legacy .agent/ line it wrote, and keeps lines the user added', async () => {
    await mkdir(path.join(root, '.git', 'info'), { recursive: true });
    await writeFile(
      path.join(root, '.git', 'info', 'exclude'),
      '*.log\n# Codoptic agent state (added automatically)\n.agent/\n.codoptic-cache/\n',
      'utf8',
    );
    expect(await ensureAgentStateExcluded(root)).toBe(true);
    const text = await readFile(path.join(root, '.git', 'info', 'exclude'), 'utf8');
    const lines = text.split(/\r?\n/);
    expect(lines).toContain('*.log');
    expect(lines).not.toContain('.agent/');
    expect(lines.filter((line) => line === '.codoptic-cache/')).toHaveLength(1);
    expect(lines).toContain('.agent/plan-threads/');
    expect(await ensureAgentStateExcluded(root)).toBe(false);
  });

  it('keeps a user-written .agent/ line that did not come from this helper', async () => {
    await mkdir(path.join(root, '.git', 'info'), { recursive: true });
    await writeFile(path.join(root, '.git', 'info', 'exclude'), '.agent/\n', 'utf8');
    await ensureAgentStateExcluded(root);
    const lines = (await readFile(path.join(root, '.git', 'info', 'exclude'), 'utf8')).split(/\r?\n/);
    expect(lines).toContain('.agent/');
  });

  it('does nothing outside a git repository or for a worktree .git file', async () => {
    expect(await ensureAgentStateExcluded(root)).toBe(false);
    await writeFile(path.join(root, '.git'), 'gitdir: /elsewhere', 'utf8');
    expect(await ensureAgentStateExcluded(root)).toBe(false);
  });
});
