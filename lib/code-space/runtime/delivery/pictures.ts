import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hardenGitArgs, HARDENED_GIT_ENV } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';

/**
 * Pictures for a pull request, pushed to a separate branch of the same repository (codoptic-proof), under a folder for the pull
 * request. They never go on the change's own branch. Plumbing only (a temporary index, commit-tree and push), so the person's
 * checkout is not touched. A failed push is reported; the pull request still opens.
 */
export const PROOF_BRANCH = 'codoptic-proof';
export const MAX_PICTURES = 10;
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
const PICTURE = /\.(png|jpe?g|webp)$/i;

export const pictureFolder = (prNumber: number): string => `pr-${prNumber}`;

export function pictureUrl(owner: string, repo: string, prNumber: number, name: string): string {
  return `https://github.com/${owner}/${repo}/blob/${PROOF_BRANCH}/${pictureFolder(prNumber)}/${encodeURIComponent(name)}?raw=true`;
}

function git(cwd: string, args: string[], extra: Record<string, string> = {}, input?: string) {
  return spawnSync('git', hardenGitArgs(['-C', cwd, ...args]), {
    encoding: 'utf8',
    input,
    env: scrubbedChildEnv(process.env, { ...HARDENED_GIT_ENV, GIT_AUTHOR_NAME: 'Codoptic', GIT_AUTHOR_EMAIL: 'codoptic@localhost.invalid', GIT_COMMITTER_NAME: 'Codoptic', GIT_COMMITTER_EMAIL: 'codoptic@localhost.invalid', ...extra }),
  });
}

const short = (text: string) => (text || '').split('\n').find((line) => line.trim())?.slice(0, 240) ?? 'git failed';

/** Pushes the pictures to codoptic-proof, in pr-<number>/. Returns the picture addresses in the description's form. */
export async function pushPictureFiles(input: { copyPath: string; prNumber: number; owner: string; repo: string; screenshots: string[] }): Promise<{ ok: true; urls: string[] } | { ok: false; why: string }> {
  const files = input.screenshots.filter((file) => PICTURE.test(file)).slice(0, MAX_PICTURES);
  if (!files.length) return { ok: false, why: 'no picture file was found' };
  const names: string[] = [];
  for (const file of files) {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) return { ok: false, why: `a picture is missing: ${path.basename(file)}` };
    if (stat.size > MAX_PICTURE_BYTES) return { ok: false, why: `a picture is larger than 5 MB: ${path.basename(file)}` };
    names.push(path.basename(file).replace(/[^A-Za-z0-9._-]+/g, '-'));
  }
  // Fetch the proof branch if the remote has one; otherwise it starts with this commit.
  const remote = git(input.copyPath, ['ls-remote', '--heads', 'origin', PROOF_BRANCH]);
  if (remote.status !== 0) return { ok: false, why: `the repository could not be read: ${short(remote.stderr)}` };
  let parent = '';
  if (remote.stdout.trim()) {
    const fetched = git(input.copyPath, ['fetch', '--quiet', 'origin', `+refs/heads/${PROOF_BRANCH}:refs/remotes/origin/${PROOF_BRANCH}`]);
    if (fetched.status !== 0) return { ok: false, why: `the proof branch could not be fetched: ${short(fetched.stderr)}` };
    parent = git(input.copyPath, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${PROOF_BRANCH}`]).stdout.trim();
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-index-'));
  const index = path.join(dir, 'index');
  try {
    const env = { GIT_INDEX_FILE: index };
    if (parent) {
      const read = git(input.copyPath, ['read-tree', parent], env);
      if (read.status !== 0) return { ok: false, why: `the proof branch could not be read: ${short(read.stderr)}` };
    }
    for (let i = 0; i < files.length; i += 1) {
      const blob = git(input.copyPath, ['hash-object', '-w', '--', files[i]!], {}).stdout.trim();
      if (!blob) return { ok: false, why: 'a picture could not be stored' };
      const added = git(input.copyPath, ['update-index', '--add', '--cacheinfo', `100644,${blob},${pictureFolder(input.prNumber)}/${names[i]}`], env);
      if (added.status !== 0) return { ok: false, why: `a picture could not be added: ${short(added.stderr)}` };
    }
    const tree = git(input.copyPath, ['write-tree'], env).stdout.trim();
    if (!tree) return { ok: false, why: 'the picture tree could not be written' };
    const commit = git(input.copyPath, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `Pictures for pull request #${input.prNumber}`]);
    if (commit.status !== 0 || !commit.stdout.trim()) return { ok: false, why: `the commit could not be made: ${short(commit.stderr)}` };
    const pushed = git(input.copyPath, ['push', '--quiet', 'origin', `${commit.stdout.trim()}:refs/heads/${PROOF_BRANCH}`]);
    if (pushed.status !== 0) return { ok: false, why: `the push was refused: ${short(pushed.stderr)}` };
    return { ok: true, urls: names.map((name) => pictureUrl(input.owner, input.repo, input.prNumber, name)) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
