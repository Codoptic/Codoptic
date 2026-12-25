import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hardenGitArgs } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';
import { PublicError } from './publicErrors';
import { WORKSPACE_BUSY_MESSAGE, whileHoldingWorkspace } from './workspaceLock';

const run = promisify(execFile);

export interface BranchChoice {
  name: string;
  current: boolean;
  /** Only on the remote so far. Switching makes a local branch that follows it. */
  remote?: string;
  /** Checked out in another folder, where git keeps it to itself. */
  elsewhere?: string;
}

const MOST = 300;

async function git(root: string, args: string[]): Promise<string> {
  // Hooks come from the repository, so switching a branch in the app never runs one.
  const { stdout } = await run('git', hardenGitArgs(['-c', 'core.hooksPath=/dev/null', '-C', root, ...args]), {
    env: scrubbedChildEnv(process.env, { GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }),
    maxBuffer: 8 * 1024 * 1024,
    timeout: 60_000,
  });
  return stdout.trim();
}

/** The project's branches, the one in use first and then by latest commit. Null when the folder is not a git repository. */
export async function listBranches(root: string): Promise<BranchChoice[] | null> {
  if ((await git(root, ['rev-parse', '--is-inside-work-tree']).catch(() => '')) !== 'true') return null;
  const [text, current] = await Promise.all([
    git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(worktreepath)', 'refs/heads', 'refs/remotes']),
    git(root, ['branch', '--show-current']),
  ]);
  const rows = text.split('\n').filter(Boolean).map((line) => line.split('\t'));
  const local = rows.filter(([ref]) => ref!.startsWith('refs/heads/')).map(([ref, folder]): BranchChoice => {
    const name = ref!.slice('refs/heads/'.length);
    return { name, current: name === current, ...(folder && name !== current ? { elsewhere: folder } : {}) };
  });
  // A repository without a commit has a branch that no ref names yet.
  if (current && !local.some((branch) => branch.current)) local.unshift({ name: current, current: true });
  const known = new Set(local.map((branch) => branch.name));
  const remote = rows.flatMap(([ref]): BranchChoice[] => {
    const [, remoteName, name] = /^refs\/remotes\/([^/]+)\/(.+)$/.exec(ref!) ?? [];
    if (!remoteName || !name || name === 'HEAD' || known.has(name)) return [];
    known.add(name);
    return [{ name, current: false, remote: remoteName }];
  });
  return [...local.sort((a, b) => Number(b.current) - Number(a.current)), ...remote].slice(0, MOST);
}

function plainReason(error: unknown): string {
  const text = String((error as { stderr?: unknown })?.stderr ?? '');
  const files = [...text.matchAll(/^\t(.+)$/gm)].map((match) => match[1]!);
  if (/would be overwritten/.test(text)) {
    const named = files.slice(0, 3).join(', ');
    return `Not switched. Unsaved work would be lost in ${named || 'some files'}${files.length > 3 ? ` and ${files.length - 3} more` : ''}. Commit or undo it first.`;
  }
  if (/resolve your current index|unmerged|while (merging|rebasing|cherry-picking)/i.test(text)) return 'Not switched. A merge or rebase is unfinished in this project. Finish it first.';
  if (/already (checked out|used by worktree)/.test(text)) return 'Not switched. That branch is open in another folder.';
  if (/already exists/.test(text)) return 'A branch with that name already exists.';
  return 'Not switched. Git refused the change.';
}

/** Switches to a listed branch, or makes a new one from here. Never forces: git keeps uncommitted work or refuses. */
export async function switchBranch(root: string, name: string, create: boolean): Promise<void> {
  const held = await whileHoldingWorkspace(root, `branch:${Date.now()}`, async () => {
    const branches = await listBranches(root);
    if (!branches) throw new PublicError('This folder is not a git repository.', 400);
    let args: string[];
    if (create) {
      if (name.startsWith('-') || !(await git(root, ['check-ref-format', '--branch', name]).then(() => true, () => false))) {
        throw new PublicError('That is not a valid branch name. Leave out spaces and characters such as ~ ^ : ?', 400);
      }
      args = ['switch', '--create', name];
    } else {
      const found = branches.find((branch) => branch.name === name);
      if (!found) throw new PublicError('That branch no longer exists.', 404);
      args = found.remote ? ['switch', '--create', name, '--track', `${found.remote}/${name}`] : ['switch', '--no-guess', name];
    }
    try {
      await git(root, args);
    } catch (error) {
      throw new PublicError(plainReason(error), 409);
    }
  });
  if (!held) throw new PublicError(WORKSPACE_BUSY_MESSAGE.replace('then restore', 'then switch branch'), 409);
}
