import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { hardenGitArgs } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';

const run = promisify(execFile);
const INSTRUCTIONS = ['AGENTS.md', 'CLAUDE.md', 'INSTRUCTIONS.md', 'PROJECT_RULES.md', 'AGENTS.override.md'];
const MOST_NOTES = 50;

export interface ProjectDetails {
  /** Null when the folder is not a git repository. */
  git: {
    branch: string;
    /** Lines added and removed since the last commit, and how many files that is, new files included. */
    added: number;
    removed: number;
    files: number;
    /** Commits not on the remote yet. Null when the branch follows none. */
    ahead: number | null;
    onGitHub: boolean;
  } | null;
  /** The project's instruction files and saved notes, relative to its folder. */
  instructions: string[];
  notes: string[];
}

export interface PullRequest {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  checks: 'passing' | 'failing' | 'running' | 'none';
}

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', hardenGitArgs(['-c', 'core.hooksPath=/dev/null', '-C', root, ...args]), {
    env: scrubbedChildEnv(process.env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }), maxBuffer: 16 * 1024 * 1024, timeout: 20_000,
  });
  return stdout.trim();
}

/** Added and removed lines in `git diff --numstat` output. A binary file has no lines and shows as "-". */
export function countLines(numstat: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of numstat.split('\n')) {
    const [plus, minus] = line.split('\t');
    added += Number(plus) || 0;
    removed += Number(minus) || 0;
  }
  return { added, removed };
}

export async function projectDetails(root: string): Promise<ProjectDetails> {
  const isFile = async (name: string) => (await fs.lstat(path.join(root, name)).catch(() => null))?.isFile() ?? false;
  const present = await Promise.all(INSTRUCTIONS.map(isFile));
  const notes = (await fs.readdir(path.join(root, 'memories'), { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isFile() && /\.(md|markdown|txt)$/i.test(entry.name)).map((entry) => `memories/${entry.name}`).sort().slice(0, MOST_NOTES);
  const files = { instructions: INSTRUCTIONS.filter((_, index) => present[index]), notes };
  if ((await git(root, ['rev-parse', '--is-inside-work-tree']).catch(() => '')) !== 'true') return { git: null, ...files };
  const [branch, status, numstat, ahead, remote] = await Promise.all([
    git(root, ['branch', '--show-current']).catch(() => ''),
    git(root, ['status', '--porcelain=v1', '--', '.']).catch(() => ''),
    // Before the first commit there is no HEAD to compare with.
    git(root, ['diff', '--numstat', 'HEAD', '--', '.']).catch(() => ''),
    git(root, ['rev-list', '--count', '@{upstream}..HEAD']).then(Number, () => null),
    git(root, ['remote', 'get-url', 'origin']).catch(() => ''),
  ]);
  return { git: { branch: branch || 'no branch', ...countLines(numstat), files: status.split('\n').filter(Boolean).length, ahead, onGitHub: /github\.com[:/]/i.test(remote) }, ...files };
}

/** What `gh pr view` says, in the four words and one check state a person needs. */
export function readPullRequest(text: string): PullRequest | null {
  const raw = JSON.parse(text) as { number?: number; url?: string; title?: string; state?: string; isDraft?: boolean; statusCheckRollup?: Array<{ status?: string; conclusion?: string; state?: string }> };
  // The address becomes a link, so only GitHub's own kind is taken.
  if (!raw.number || !/^https:\/\/[^/\s]+\/[^\s]+\/pull\/\d+$/.test(raw.url ?? '')) return null;
  const results = (raw.statusCheckRollup ?? []).map((check) => String(check.conclusion || check.state || check.status || '').toUpperCase());
  const checks = !results.length ? 'none' : results.some((result) => /FAIL|ERROR|TIMED_OUT|CANCELLED|ACTION_REQUIRED/.test(result)) ? 'failing' : results.every((result) => /SUCCESS|NEUTRAL|SKIPPED/.test(result)) ? 'passing' : 'running';
  const state = raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : raw.isDraft ? 'draft' : 'open';
  return { number: raw.number, url: raw.url!, title: String(raw.title ?? '').slice(0, 200), state, checks };
}

/** The pull request of the branch in use, through the person's own signed-in `gh`. Null when there is none, or gh cannot say. */
export async function branchPullRequest(root: string): Promise<PullRequest | null> {
  try {
    const { stdout } = await run('gh', ['pr', 'view', '--json', 'number,url,title,state,isDraft,statusCheckRollup'], { cwd: root, env: scrubbedChildEnv(process.env, { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }), timeout: 12_000, maxBuffer: 4 * 1024 * 1024 });
    return readPullRequest(stdout);
  } catch {
    return null;
  }
}
