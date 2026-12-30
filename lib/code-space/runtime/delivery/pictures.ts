import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { READ_TIMEOUT_MS, runGit, WRITE_TIMEOUT_MS, type GitRun } from './gitRun';

/**
 * Pictures for a pull request, pushed to a separate branch of the same repository (codoptic-proof), under a folder for the pull
 * request. They never go on the change's own branch. Plumbing only (a temporary index, commit-tree and push), so the person's
 * checkout is not touched. Asynchronous with timeouts (gitRun.ts). A failed push is reported; the pull request still opens.
 */
export const PROOF_BRANCH = 'codoptic-proof';
export const MAX_PICTURES = 10;
export const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
const PICTURE = /\.(png|jpe?g|webp)$/i;
const AUTHOR = { GIT_AUTHOR_NAME: 'Codoptic', GIT_AUTHOR_EMAIL: 'codoptic@localhost.invalid', GIT_COMMITTER_NAME: 'Codoptic', GIT_COMMITTER_EMAIL: 'codoptic@localhost.invalid' };

export const pictureFolder = (prNumber: number): string => `pr-${prNumber}`;

export function pictureUrl(owner: string, repo: string, prNumber: number, name: string): string {
  return `https://github.com/${owner}/${repo}/blob/${PROOF_BRANCH}/${pictureFolder(prNumber)}/${encodeURIComponent(name)}?raw=true`;
}

const short = (text: string) => (text || '').split('\n').find((line) => line.trim())?.slice(0, 240) ?? 'git failed';
const why = (run: GitRun, fallback: string) => (run.error ? run.error : `${fallback}: ${short(run.stderr)}`);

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
  const cwd = input.copyPath;
  // Fetch the proof branch if the remote has one; otherwise it starts with this commit.
  const remote = await runGit(cwd, ['ls-remote', '--heads', 'origin', PROOF_BRANCH], { timeoutMs: READ_TIMEOUT_MS });
  if (remote.error || remote.status !== 0) return { ok: false, why: `the repository could not be read: ${remote.error ?? short(remote.stderr)}` };
  let parent = '';
  if (remote.stdout.trim()) {
    const fetched = await runGit(cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${PROOF_BRANCH}:refs/remotes/origin/${PROOF_BRANCH}`], { timeoutMs: WRITE_TIMEOUT_MS });
    if (fetched.error || fetched.status !== 0) return { ok: false, why: `the proof branch could not be fetched: ${fetched.error ?? short(fetched.stderr)}` };
    parent = (await runGit(cwd, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${PROOF_BRANCH}`], { timeoutMs: READ_TIMEOUT_MS })).stdout.trim();
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-index-'));
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    if (parent) {
      const read = await runGit(cwd, ['read-tree', parent], { timeoutMs: READ_TIMEOUT_MS, env });
      if (read.error || read.status !== 0) return { ok: false, why: why(read, 'the proof branch could not be read') };
    }
    for (let i = 0; i < files.length; i += 1) {
      const blob = (await runGit(cwd, ['hash-object', '-w', '--', files[i]!], { timeoutMs: READ_TIMEOUT_MS })).stdout.trim();
      if (!blob) return { ok: false, why: 'a picture could not be stored' };
      const added = await runGit(cwd, ['update-index', '--add', '--cacheinfo', `100644,${blob},${pictureFolder(input.prNumber)}/${names[i]}`], { timeoutMs: READ_TIMEOUT_MS, env });
      if (added.error || added.status !== 0) return { ok: false, why: why(added, 'a picture could not be added') };
    }
    const tree = (await runGit(cwd, ['write-tree'], { timeoutMs: READ_TIMEOUT_MS, env })).stdout.trim();
    if (!tree) return { ok: false, why: 'the picture tree could not be written' };
    const commit = await runGit(cwd, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `Pictures for pull request #${input.prNumber}`], { timeoutMs: READ_TIMEOUT_MS, env: AUTHOR });
    if (commit.error || commit.status !== 0 || !commit.stdout.trim()) return { ok: false, why: why(commit, 'the commit could not be made') };
    const pushed = await runGit(cwd, ['push', '--quiet', 'origin', `${commit.stdout.trim()}:refs/heads/${PROOF_BRANCH}`], { timeoutMs: WRITE_TIMEOUT_MS });
    if (pushed.error || pushed.status !== 0) return { ok: false, why: why(pushed, 'the push was refused') };
    return { ok: true, urls: names.map((name) => pictureUrl(input.owner, input.repo, input.prNumber, name)) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
