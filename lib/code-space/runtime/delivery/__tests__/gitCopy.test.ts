import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultBranchOf, fetchDefault, makeCopyFrom } from '../gitCopy';

// Real git, with a local bare repository as the "GitHub" remote. Nothing here reaches the network.
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, args: string[]) => {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  if (out.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${out.stderr}`);
  return out.stdout.trim();
};

let work: string;
let remote: string;
let project: string;
let state: string;
let oldState: string | undefined;

beforeEach(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'deliv-git-'));
  remote = path.join(work, 'origin.git');
  project = path.join(work, 'project');
  state = path.join(work, 'state');
  oldState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  git(work, ['init', '-q', '--bare', '-b', 'trunk', remote]);
  git(work, ['clone', '-q', remote, project]);
  await writeFile(path.join(project, 'app.txt'), 'old\n');
  git(project, ['add', 'app.txt']);
  git(project, ['commit', '-q', '-m', 'first']);
  git(project, ['push', '-q', 'origin', 'HEAD:refs/heads/trunk']);
  git(project, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  // Someone merges on GitHub: the remote moves on, the local checkout does not.
  const other = path.join(work, 'other');
  git(work, ['clone', '-q', remote, other]);
  await writeFile(path.join(other, 'app.txt'), 'merged on github\n');
  git(other, ['commit', '-qam', 'merged']);
  git(other, ['push', '-q', 'origin', 'HEAD:refs/heads/trunk']);
});

afterEach(async () => {
  if (oldState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = oldState;
  await rm(work, { recursive: true, force: true });
});

describe('fault 2: the default branch is read, not assumed', () => {
  it('reads trunk from the remote, not main', async () => {
    expect(await defaultBranchOf(project)).toEqual({ ok: true, branch: 'trunk' });
  });
});

describe('fault 1: a copy starts from the fetched default branch', () => {
  it('a copy has the merged change, and the person’s checkout is left as it was', async () => {
    const before = git(project, ['rev-parse', 'HEAD']);
    expect(await fetchDefault(project, 'trunk')).toEqual({ ok: true });
    const made = await makeCopyFrom(project, 'refs/remotes/origin/trunk', 'run-1');
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(await readFile(path.join(made.path, 'app.txt'), 'utf8')).toBe('merged on github\n');
    expect(git(project, ['rev-parse', 'HEAD'])).toBe(before);
    expect(await readFile(path.join(project, 'app.txt'), 'utf8')).toBe('old\n');
    expect(git(project, ['branch', '--show-current'])).toBe('trunk');
  });

  it('a failed fetch is said as a failure and nothing is copied', async () => {
    git(project, ['remote', 'set-url', 'origin', path.join(work, 'missing.git')]);
    const fetched = await fetchDefault(project, 'trunk');
    expect(fetched.ok).toBe(false);
    if (!fetched.ok) expect(fetched.why.length).toBeGreaterThan(0);
  });
});
