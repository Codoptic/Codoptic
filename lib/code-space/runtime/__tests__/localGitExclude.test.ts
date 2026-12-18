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
    expect(text.match(/^\.agent\/$/gm)).toHaveLength(1);
    expect(text).toContain('.codoptic-cache/');
  });

  it('does nothing outside a git repository or for a worktree .git file', async () => {
    expect(await ensureAgentStateExcluded(root)).toBe(false);
    await writeFile(path.join(root, '.git'), 'gitdir: /elsewhere', 'utf8');
    expect(await ensureAgentStateExcluded(root)).toBe(false);
  });
});
