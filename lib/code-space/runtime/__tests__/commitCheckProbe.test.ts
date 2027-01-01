import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planCommit } from '../commitSafety';

// A Go file an independent check writes for one run carries a marker on its first line. Such a file is never committed;
// a file of the person's own with the same name is.
let repo: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-probe-'));
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'main.go'), 'package main\n', 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  await mkdir(path.join(repo, 'pkg'), { recursive: true });
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('planCommit and a check\'s temporary Go file', () => {
  it('leaves out a marked probe file, and commits a file of the same name without the marker', async () => {
    await writeFile(path.join(repo, 'pkg', 'codoptic_show_test.go'), '// codoptic-independent-probe: written by Codoptic for one check and removed after it. Safe to delete.\npackage pkg\n', 'utf8');
    await writeFile(path.join(repo, 'pkg', 'codoptic_independent_copy_test.go'), 'package pkg\n', 'utf8');
    await writeFile(path.join(repo, 'pkg', 'codoptic_show_test.go.bak'), '// codoptic-independent-probe\n', 'utf8');
    const plan = planCommit(repo);
    expect(plan.files).toContain('pkg/codoptic_independent_copy_test.go');
    expect(plan.files).toContain('pkg/codoptic_show_test.go.bak');
    expect(plan.files).not.toContain('pkg/codoptic_show_test.go');
    expect(plan.excluded.map((item) => item.path)).not.toContain('pkg/codoptic_show_test.go');
  });

  it('commits a file with the probe name whose first line is the person\'s own', async () => {
    await writeFile(path.join(repo, 'pkg', 'codoptic_show_test.go'), 'package pkg\n// codoptic-independent-probe is mentioned later\n', 'utf8');
    const plan = planCommit(repo);
    expect(plan.files).toContain('pkg/codoptic_show_test.go');
  });
});
