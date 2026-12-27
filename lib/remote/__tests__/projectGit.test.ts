// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gh } from '@/lib/code-space/runtime/pullRequests/gh';
import { acquireWorkspaceLock, releaseWorkspaceLock } from '@/lib/code-space/runtime/workspaceLock';
import { chooseFiles, cleanMessage, diffOf, GitRefusal, pullRequestOf, readProjectGit, runGitAction, safeRelative, type GitAction } from '@/lib/remote/projectGit';
import { parseNumstatZ, parseStatusV2 } from '@/lib/code-space/runtime/gitManager';

vi.mock('@/lib/code-space/runtime/pullRequests/gh', () => ({ gh: vi.fn() }));
const ghMock = vi.mocked(gh);

let root = '';
let remote = '';
let other = '';
const scratch: string[] = [];

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const place = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const placeIn = (dir: string, rel: string, text: string) => writeFileSync(path.join(dir, rel), text);
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const act = (input: Record<string, unknown>, deps?: Parameters<typeof runGitAction>[2]) => runGitAction(root, input as unknown as GitAction, deps);
const scratchDir = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  scratch.push(dir);
  return dir;
};
const identity = (dir: string) => {
  git(dir, 'config', 'user.name', 'Tester');
  git(dir, 'config', 'user.email', 'tester@example.invalid');
  git(dir, 'config', 'commit.gpgsign', 'false');
  // Hooks come from this test's own folder, never from a global setting.
  git(dir, 'config', 'core.hooksPath', '.git/hooks');
};

beforeEach(() => {
  ghMock.mockReset();
  remote = scratchDir('phone-remote-');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  root = scratchDir('phone-project-');
  git(root, 'init', '-q', '-b', 'main');
  identity(root);
  place('a.txt', 'one\n');
  place('b.txt', 'bee\n');
  place('c.txt', 'cee\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'start');
  git(root, 'remote', 'add', 'origin', remote);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  other = scratchDir('phone-other-');
  execFileSync('git', ['clone', '-q', remote, other]);
  identity(other);
});

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('reading git output', () => {
  it('keeps names with spaces, renames and untracked files whole', () => {
    const status = ['# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1', '1 .M N... 100644 100644 100644 h1 h2 notes final.md', '2 R. N... 100644 100644 100644 h1 h2 R100 new name.txt', 'old name.txt', '? draft ünï.md', ''].join('\0');
    const parsed = parseStatusV2(status);
    expect(parsed).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 });
    expect(parsed.files).toEqual([
      { path: 'notes final.md', kind: 'modified', staged: false, untracked: false },
      { path: 'new name.txt', oldPath: 'old name.txt', kind: 'renamed', staged: true, untracked: false },
      { path: 'draft ünï.md', kind: 'new', staged: false, untracked: true },
    ]);
  });

  it('counts a rename by its new path', () => {
    const counts = parseNumstatZ('3\t1\t\0old.txt\0new.txt\0' + '2\t0\tplain file.md\0');
    expect(counts.get('new.txt')).toEqual({ added: 3, removed: 1 });
    expect(counts.get('plain file.md')).toEqual({ added: 2, removed: 0 });
  });

  it('refuses names that are options, absolute or climb out of the project', () => {
    expect(safeRelative('-rf')).toBe(false);
    expect(safeRelative('/etc/passwd')).toBe(false);
    expect(safeRelative('../x')).toBe(false);
    expect(safeRelative('a/./b')).toBe(false);
    expect(safeRelative('my file (1).txt')).toBe(true);
  });
});

describe('committing exactly the chosen files', () => {
  it('commits only the chosen files and leaves other staged work staged', async () => {
    place('a.txt', 'one more\n');
    place('b.txt', 'bee more\n');
    git(root, 'add', 'b.txt');
    const result = await act({ do: 'commit', requestId: 'commit-0001', files: ['a.txt'], message: 'Change a' });
    expect(result.status).toBe(200);
    expect(git(root, 'show', '--name-only', '--format=', 'HEAD')).toBe('a.txt');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('b.txt');
    expect(git(root, 'diff', '--name-only')).toBe('');
  });

  it('commits names with spaces, unicode, a rename and a deletion together', async () => {
    place('file with spaces é.md', 'new\n');
    git(root, 'mv', 'c.txt', 'see.txt');
    rmSync(path.join(root, 'b.txt'));
    const view = await readProjectGit(root);
    expect(view.files.map((file) => file.path).sort()).toEqual(['b.txt', 'file with spaces é.md', 'see.txt'].sort());
    const result = await act({ do: 'commit', requestId: 'commit-0002', files: ['file with spaces é.md', 'see.txt', 'b.txt'], message: 'Tidy up' });
    expect(result.body).toMatchObject({ ok: true });
    const shown = git(root, '-c', 'core.quotePath=false', 'show', '--name-status', '--format=', 'HEAD').split('\n').sort();
    expect(shown).toEqual(expect.arrayContaining(['A\tfile with spaces é.md', 'D\tb.txt']));
    expect(shown.join('\n')).toMatch(/R\d+\tc\.txt\tsee\.txt/);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it('refuses a file that has not changed, an option-like name and a secret file', async () => {
    const unchanged = await act({ do: 'commit', requestId: 'commit-0003', files: ['a.txt', 'nothing.txt'], message: 'x' });
    expect(unchanged.body).toMatchObject({ ok: false, code: 'not_changed' });
    const option = await act({ do: 'commit', requestId: 'commit-0004', files: ['--amend'], message: 'x' });
    expect(option.body).toMatchObject({ ok: false, code: 'bad_path' });
    place('.env', 'LOCAL=1\n');
    const secret = await act({ do: 'commit', requestId: 'commit-0005', files: ['.env'], message: 'Add env' });
    expect(secret.status).toBe(409);
    expect(secret.body.said).toContain('.env');
    expect(git(root, 'log', '--oneline').split('\n')).toHaveLength(1);
  });

  it('keeps a merge unfinished when only part of it is chosen', async () => {
    place('a.txt', 'changed\n');
    place('b.txt', 'changed too\n');
    writeFileSync(path.join(root, '.git', 'MERGE_HEAD'), `${git(root, 'rev-parse', 'HEAD')}\n`);
    const partial = await act({ do: 'commit', requestId: 'commit-0006', files: ['a.txt'], message: 'Partial' });
    expect(partial.body).toMatchObject({ ok: false, code: 'merging' });
    rmSync(path.join(root, '.git', 'MERGE_HEAD'));
  });

  it('says what a failing hook printed and commits nothing', async () => {
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\necho "lint: unused variable in a.txt" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    place('a.txt', 'linted\n');
    const result = await act({ do: 'commit', requestId: 'commit-0007', files: ['a.txt'], message: 'Lint me' });
    expect(result.body).toMatchObject({ ok: false, code: 'hook' });
    expect((result.body as { detail?: string[] }).detail?.join('\n')).toContain('lint: unused variable');
    expect(git(root, 'log', '--oneline').split('\n')).toHaveLength(1);
  });

  it('is refused while another run holds the project', async () => {
    place('a.txt', 'busy\n');
    acquireWorkspaceLock(root, 'run-1');
    try {
      const result = await act({ do: 'commit', requestId: 'commit-0008', files: ['a.txt'], message: 'Later' });
      expect(result).toMatchObject({ status: 409, body: { ok: false, code: 'busy' } });
    } finally {
      releaseWorkspaceLock(root, 'run-1');
    }
  });
});

describe('pushing and pulling', () => {
  it('asks before the default branch is pushed, then pushes it when confirmed', async () => {
    place('a.txt', 'pushed\n');
    await act({ do: 'commit', requestId: 'commit-0009', files: ['a.txt'], message: 'Push me' });
    const asked = await act({ do: 'push', requestId: 'push-00001' });
    expect(asked).toMatchObject({ status: 409, body: { ok: false, code: 'confirm_default' } });
    const sent = await act({ do: 'push', requestId: 'push-00002', confirmDefault: true });
    expect(sent.body).toMatchObject({ ok: true });
    expect(git(remote, 'log', '-1', '--format=%s', 'main')).toBe('Push me');
  });

  it('pushes a feature branch without asking, and never forces', async () => {
    await act({ do: 'switch', requestId: 'switch-0001', name: 'feature/x', create: true });
    place('a.txt', 'feature\n');
    await act({ do: 'commit', requestId: 'commit-0010', files: ['a.txt'], message: 'Feature' });
    const sent = await act({ do: 'push', requestId: 'push-00003' });
    expect(sent.body).toMatchObject({ ok: true, said: 'Pushed feature/x to origin.' });
    expect(git(remote, 'branch', '--list', 'feature/x')).toContain('feature/x');
  });

  it('says what a branch adds to the default branch, and nothing on the default branch itself', async () => {
    place('a.txt', 'one\n');
    await act({ do: 'commit', requestId: 'commit-0020', files: ['a.txt'], message: 'On main, not pushed' });
    expect((await readProjectGit(root)).adds).toEqual([]);
    await act({ do: 'push', requestId: 'push-00020', confirmDefault: true });
    await act({ do: 'switch', requestId: 'switch-0020', name: 'feature/adds', create: true });
    expect((await readProjectGit(root)).adds).toEqual([]);
    place('a.txt', 'two\n');
    await act({ do: 'commit', requestId: 'commit-0021', files: ['a.txt'], message: 'Only this one' });
    const view = await readProjectGit(root);
    expect(view.adds).toEqual(['Only this one']);
    expect(view.commits.length).toBeGreaterThan(1);
  });

  it('says to pull first when the remote has commits this project does not', async () => {
    placeIn(other, 'b.txt', 'from the other side\n');
    git(other, 'commit', '-qam', 'Other side');
    git(other, 'push', '-q', 'origin', 'main');
    place('a.txt', 'local\n');
    await act({ do: 'commit', requestId: 'commit-0011', files: ['a.txt'], message: 'Local' });
    const rejected = await act({ do: 'push', requestId: 'push-00004', confirmDefault: true });
    expect(rejected.body).toMatchObject({ ok: false, code: 'rejected' });
    expect((rejected.body as { said: string }).said).toContain('Pull first');
  });

  it('pulls only fast-forward and brings the other side in', async () => {
    placeIn(other, 'c.txt', 'other side wrote this\n');
    git(other, 'commit', '-qam', 'Ahead');
    git(other, 'push', '-q', 'origin', 'main');
    const pulled = await act({ do: 'pull', requestId: 'pull-00001' });
    expect(pulled.body).toMatchObject({ ok: true });
    expect(read('c.txt')).toBe('other side wrote this\n');
  });

  it('refuses a pull that would need a merge', async () => {
    placeIn(other, 'c.txt', 'other\n');
    git(other, 'commit', '-qam', 'Other');
    git(other, 'push', '-q', 'origin', 'main');
    place('a.txt', 'mine\n');
    git(root, 'commit', '-qam', 'Mine');
    const refused = await act({ do: 'pull', requestId: 'pull-00002' });
    expect(refused.body).toMatchObject({ ok: false, code: 'diverged' });
  });
});

describe('a branch that follows main', () => {
  it.each([true, false])('goes up under its own name and adds nothing to main (main kept here: %s)', async (kept) => {
    git(root, 'switch', '-q', '-c', 'work', '--track', 'origin/main');
    if (!kept) git(root, 'branch', '-q', '-D', 'main');
    place('a.txt', 'work\n');
    await act({ do: 'commit', requestId: 'commit-0060', files: ['a.txt'], message: 'Work' });
    const main = git(remote, 'rev-parse', 'main');
    expect((await act({ do: 'push', requestId: 'push-00060' })).body).toMatchObject({ ok: true });
    expect(git(remote, 'rev-parse', 'main')).toBe(main);
    expect(git(remote, 'rev-parse', 'work')).toBe(git(root, 'rev-parse', 'HEAD'));
  });
});

describe('what the review found', () => {
  it('asks before pushing the branch the remote calls its default, even when this project was never told', async () => {
    git(root, 'branch', '-q', '-m', 'main', 'trunk');
    git(root, 'push', '-q', '-u', 'origin', 'trunk');
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
    expect((await act({ do: 'push', requestId: 'push-00070' })).body).toMatchObject({ code: 'confirm_default' });
    git(root, 'switch', '-q', '-c', 'work', '--track', 'origin/trunk');
    place('a.txt', 'work\n');
    await act({ do: 'commit', requestId: 'commit-0070', files: ['a.txt'], message: 'Work' });
    const before = git(remote, 'rev-parse', 'trunk');
    expect((await act({ do: 'push', requestId: 'push-00071' })).body).toMatchObject({ ok: true });
    expect(git(remote, 'rev-parse', 'trunk')).toBe(before);
  });

  it('shows where a new link points and not what is there', async () => {
    place('.env', 'AWS_ACCESS_KEY_ID=canary-value\n');
    symlinkSync('.env', path.join(root, 'notes.txt'));
    const shown = await diffOf(root, { path: 'notes.txt', staged: false });
    expect(shown.diff).toContain('+.env');
    expect(shown.diff).not.toContain('canary-value');
  });

  it('never gives a secret file to the model for a message', async () => {
    place('.env', 'AWS_ACCESS_KEY_ID=canary-value\n');
    place('a.txt', 'two\n');
    const draft = vi.fn(async (_prompt: string) => 'Change a');
    await act({ do: 'suggest_message', files: ['.env', 'a.txt'] }, { draft });
    expect(draft.mock.calls[0]![0]).not.toMatch(/canary-value|\.env/);
    expect((await act({ do: 'suggest_message', files: ['.env'] }, { draft })).body).toMatchObject({ ok: false, code: 'secret' });
  });
});

describe('discarding and putting back', () => {
  it('does not put an old copy over what was written since', async () => {
    place('a.txt', 'changed\n');
    place('n.txt', 'first\n');
    const { undoId } = (await act({ do: 'discard', requestId: 'discard-060', files: ['a.txt', 'n.txt'] })).body as { undoId: string };
    place('n.txt', 'newer\n');
    expect((await act({ do: 'undo_discard', requestId: 'undo-00060', undoId })).body).toMatchObject({ ok: false, code: 'changed' });
    expect(read('n.txt')).toBe('newer\n');
    expect(read('a.txt')).toBe('one\n');
  });

  it('keeps a copy, discards, and puts everything back on undo', async () => {
    place('a.txt', 'changed\n');
    place('new file.txt', 'hello\n');
    const discarded = await act({ do: 'discard', requestId: 'discard-001', files: ['a.txt', 'new file.txt'] });
    expect(discarded.body).toMatchObject({ ok: true });
    const undoId = (discarded.body as { undoId: string }).undoId;
    expect(undoId).toMatch(/^[a-z0-9-]{6,40}$/);
    expect(read('a.txt')).toBe('one\n');
    expect(existsSync(path.join(root, 'new file.txt'))).toBe(false);
    expect(git(root, 'rev-parse', '--verify', '-q', `refs/codoptic/discarded/${undoId}`)).not.toBe('');
    const back = await act({ do: 'undo_discard', requestId: 'undo-00001', undoId });
    expect(back.body).toMatchObject({ ok: true });
    expect(read('a.txt')).toBe('changed\n');
    expect(read('new file.txt')).toBe('hello\n');
    expect(git(root, 'status', '--porcelain').split('\n').sort()).toEqual(['?? "new file.txt"', 'M a.txt']);
    const again = await act({ do: 'undo_discard', requestId: 'undo-00002', undoId });
    expect(again.status).toBe(409);
  });

  it('refuses to discard a secret file', async () => {
    place('.env', 'TOKEN_LOCAL=1\n');
    const refused = await act({ do: 'discard', requestId: 'discard-002', files: ['.env'] });
    expect(refused.body).toMatchObject({ ok: false, code: 'secret' });
    expect(existsSync(path.join(root, '.env'))).toBe(true);
  });
});

describe('the default-branch check and new branches', () => {
  it('refuses a switch to a name that starts with a dash', async () => {
    const refused = await act({ do: 'switch', requestId: 'switch-0002', name: '-evil', create: false });
    expect(refused.body).toMatchObject({ ok: false });
  });

  it('starts git in a folder that has none, and then reads it', async () => {
    const plain = scratchDir('phone-plain-');
    expect((await readProjectGit(plain)).repo).toBe('none');
    const started = await runGitAction(plain, { do: 'init', requestId: 'init-00001' } as GitAction);
    expect(started.body).toMatchObject({ ok: true });
    expect((await readProjectGit(plain)).repo).toBe('top');
  });
});

describe('diffs', () => {
  it('shows an untracked file as all added', async () => {
    place('fresh.md', 'one\ntwo\n');
    const view = await diffOf(root, { path: 'fresh.md', staged: false });
    expect(view.diff).toContain('+one\n+two');
    expect(view.cut).toBe(false);
  });

  it('cuts a very large diff and says so', async () => {
    place('big.txt', `${'x'.repeat(300 * 1024)}\n`);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'Big');
    place('big.txt', `${'y'.repeat(300 * 1024)}\n`);
    const view = await diffOf(root, { path: 'big.txt', staged: false });
    expect(view.cut).toBe(true);
    expect(Buffer.byteLength(view.diff, 'utf8')).toBeLessThanOrEqual(200 * 1024);
  });

  it('refuses secret files, names outside the project and links that lead out', async () => {
    place('.env', 'A=1\n');
    await expect(diffOf(root, { path: '.env', staged: false })).rejects.toMatchObject({ code: 'secret', status: 403 });
    await expect(diffOf(root, { path: '../outside.txt', staged: false })).rejects.toBeInstanceOf(GitRefusal);
    const outside = scratchDir('phone-outside-');
    writeFileSync(path.join(outside, 'secret-note.txt'), 'elsewhere\n');
    symlinkSync(outside, path.join(root, 'link'));
    await expect(diffOf(root, { path: 'link/secret-note.txt', staged: false })).rejects.toMatchObject({ code: 'outside' });
  });

  it('shows what one commit did to a file', async () => {
    place('a.txt', 'two\n');
    git(root, 'commit', '-qam', 'Two');
    const hash = git(root, 'rev-parse', '--short', 'HEAD');
    const files = await commitFilesOfCheck(hash);
    expect(files).toEqual(['a.txt']);
    const view = await diffOf(root, { path: 'a.txt', staged: false, commit: hash });
    expect(view.diff).toContain('+two');
  });
});

async function commitFilesOfCheck(hash: string): Promise<string[]> {
  const { commitFilesOf } = await import('@/lib/remote/projectGit');
  return (await commitFilesOf(root, hash)).files.map((file) => file.path);
}

describe('pull request and commit messages', () => {
  it('says so plainly when gh is missing, and reports no pull request as null', async () => {
    ghMock.mockResolvedValueOnce({ ok: false, kind: 'missing', message: 'The GitHub CLI (gh) is not installed on this Mac.' });
    expect(await pullRequestOf(root)).toEqual({ pull: null, unavailable: 'The GitHub CLI (gh) is not installed on this Mac.' });
    ghMock.mockResolvedValueOnce({ ok: false, kind: 'failed', message: 'no pull requests found for branch "main"' });
    expect(await pullRequestOf(root)).toEqual({ pull: null });
  });

  it('pushes first, then opens the pull request with gh and no extra flags', async () => {
    await act({ do: 'switch', requestId: 'switch-0003', name: 'feature/pr', create: true });
    place('a.txt', 'for review\n');
    await act({ do: 'commit', requestId: 'commit-0012', files: ['a.txt'], message: 'For review' });
    ghMock.mockResolvedValueOnce({ ok: true, stdout: 'https://github.com/acme/app/pull/42\n' });
    const opened = await act({ do: 'open_pull', requestId: 'pr-0000001', title: 'Review me', body: 'Please look', draft: true });
    expect(opened.body).toMatchObject({ ok: true, number: 42, url: 'https://github.com/acme/app/pull/42' });
    const args = ghMock.mock.calls[0]![0];
    expect(args.slice(0, 2)).toEqual(['pr', 'create']);
    expect(args).toContain('--draft');
    expect(args.join(' ')).not.toMatch(/co-authored|generated/i);
    expect(git(remote, 'branch', '--list', 'feature/pr')).toContain('feature/pr');
  });

  it('will not open a pull request from the default branch', async () => {
    const refused = await act({ do: 'open_pull', requestId: 'pr-0000002', title: 'Nope', body: '' });
    expect(refused.body).toMatchObject({ ok: false, code: 'default' });
    expect(ghMock).not.toHaveBeenCalled();
  });

  it('suggests a message from a model and strips trailers, or falls back to file names', async () => {
    place('a.txt', 'suggested\n');
    const drafted = await act({ do: 'suggest_message', files: ['a.txt'] }, { draft: async () => 'Tidy a.txt\n\nCo-Authored-By: Someone <x@example.invalid>\nGenerated with Claude' });
    expect(drafted.body).toMatchObject({ ok: true, message: 'Tidy a.txt' });
    place('b.txt', 'also\n');
    const fallback = await act({ do: 'suggest_message', files: ['a.txt', 'b.txt'] }, { draft: async () => null });
    expect(fallback.body).toMatchObject({ ok: true, message: 'Update a.txt, b.txt' });
    expect(cleanMessage('```\nFix it\n```\nGenerated with Claude Code')).toBe('Fix it');
  });

  it('chooses both sides of a rename and refuses what is not changed', () => {
    const files = [{ path: 'new.txt', oldPath: 'old.txt', kind: 'renamed' as const, staged: true, untracked: false, added: 0, removed: 0 }];
    expect(chooseFiles(files, ['new.txt']).sort()).toEqual(['new.txt', 'old.txt']);
    expect(() => chooseFiles(files, ['other.txt'])).toThrow(GitRefusal);
  });
});
