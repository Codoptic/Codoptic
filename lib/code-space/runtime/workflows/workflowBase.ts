import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A writing or reading step starts from one commit that holds every earlier writing step it depends on. One source is its branch
 * as it is. Several are merged, in workflow order, into a temporary branch that is removed afterwards. Two that change the same
 * lines cannot be combined: the step does not start, and the project is not touched.
 */
export interface BaseSource {
  step: string;
  branch: string;
  changedFiles: string[];
}

export type BaseStart =
  | { ok: true; ref?: string; release: () => void }
  | { ok: false; reason: string };

const IDENTITY = ['-c', 'user.name=Codoptic', '-c', 'user.email=codoptic@localhost'];

function git(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('git', [...IDENTITY, ...args], { cwd, encoding: 'utf8' });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

export function combineBranches(root: string, runId: string, sources: BaseSource[]): BaseStart {
  if (sources.length === 0) return { ok: true, release: () => {} };
  if (sources.length === 1) return { ok: true, ref: sources[0]!.branch, release: () => {} };
  const stamp = Date.now().toString(36);
  const name = `codoptic/base-${runId.replace(/[^A-Za-z0-9-]/g, '').slice(0, 24)}-${stamp}`;
  const folder = mkdtempSync(path.join(os.tmpdir(), 'codoptic-base-'));
  const removeFolder = () => {
    git(root, ['worktree', 'remove', '--force', folder]);
    rmSync(folder, { recursive: true, force: true });
    git(root, ['worktree', 'prune']);
  };
  const made = git(root, ['worktree', 'add', '--detach', folder, sources[0]!.branch]);
  if (made.status !== 0) {
    removeFolder();
    return { ok: false, reason: `Could not start from ${sources[0]!.step}'s work: ${made.stderr.trim().split('\n')[0] ?? 'git refused it'}.` };
  }
  for (let index = 1; index < sources.length; index += 1) {
    const next = sources[index]!;
    const merged = git(folder, ['merge', '--no-edit', '--no-ff', next.branch]);
    if (merged.status !== 0) {
      const files = git(folder, ['diff', '--name-only', '--diff-filter=U']).stdout.trim().split('\n').filter(Boolean);
      git(folder, ['merge', '--abort']);
      removeFolder();
      const earlier = sources.slice(0, index).map((source) => source.step).join(', ');
      return {
        ok: false,
        reason: `The steps ${earlier} and ${next.step} changed the same file${files.length === 1 ? '' : 's'} (${files.join(', ') || 'unknown'}), so this step cannot start from both. Nothing in the project changed.`,
      };
    }
  }
  const head = git(folder, ['rev-parse', 'HEAD']).stdout.trim();
  removeFolder();
  const branch = git(root, ['branch', name, head]);
  if (branch.status !== 0) return { ok: false, reason: `Could not make the temporary branch: ${branch.stderr.trim().split('\n')[0] ?? 'git refused it'}.` };
  return {
    ok: true,
    ref: name,
    release: () => {
      git(root, ['branch', '-D', name]);
    },
  };
}
