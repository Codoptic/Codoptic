import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { hardenGitArgs } from '@/lib/security/gitSafety';
import { scrubbedChildEnv } from '@/lib/security/secrets';

const execFileAsync = promisify(execFile);

export interface GitRunOptions {
  /** Keep the output exactly as git wrote it (needed for -z output, where a trailing or leading space is a name). */
  raw?: boolean;
  timeout?: number;
  env?: Record<string, string>;
}

/**
 * Runs one git command with a fixed argument list (never a shell line). No prompts, and pathspecs are literal so a
 * name with * or [ is not a pattern. Hooks are left to run: a commit or push should behave as it does on the Mac.
 */
export async function runGit(rootPath: string, args: string[], options: GitRunOptions = {}): Promise<string> {
  const { stdout } = await execFileAsync('git', hardenGitArgs(['-C', rootPath, ...args]), {
    env: scrubbedChildEnv(process.env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_LITERAL_PATHSPECS: '1', ...options.env }),
    maxBuffer: 16 * 1024 * 1024,
    timeout: options.timeout ?? 60_000,
  });
  return options.raw ? stdout : stdout.trim();
}

export type ChangeKind = 'modified' | 'new' | 'deleted' | 'renamed' | 'copied' | 'type changed' | 'conflict';

export interface ChangedPath {
  path: string;
  /** Where a renamed or copied file came from. */
  oldPath?: string;
  kind: ChangeKind;
  /** Something about this file is staged. */
  staged: boolean;
  untracked: boolean;
  added: number;
  removed: number;
}

export interface GitChanges {
  /** The branch in use, or null when HEAD is detached or there is no commit yet. */
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: ChangedPath[];
}

const KIND: Record<string, ChangeKind> = { M: 'modified', A: 'new', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', U: 'conflict', '?': 'new' };

/**
 * Reads `git status --porcelain=v2 -z --branch`. The fields before a path are fixed in number, so a path with spaces is
 * kept whole; a rename or copy is followed by its old path as the next field.
 */
export function parseStatusV2(output: string): Omit<GitChanges, 'files'> & { files: Array<Omit<ChangedPath, 'added' | 'removed'>> } {
  const out = { branch: null as string | null, upstream: null as string | null, ahead: 0, behind: 0, files: [] as Array<Omit<ChangedPath, 'added' | 'removed'>> };
  const fields = output.split('\0');
  let headName = '';
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    if (!field) continue;
    if (field.startsWith('# ')) {
      if (field.startsWith('# branch.head ')) headName = field.slice('# branch.head '.length);
      else if (field.startsWith('# branch.upstream ')) out.upstream = field.slice('# branch.upstream '.length);
      else if (field.startsWith('# branch.ab ')) {
        const [ahead, behind] = field.slice('# branch.ab '.length).split(' ');
        out.ahead = Math.abs(Number(ahead)) || 0;
        out.behind = Math.abs(Number(behind)) || 0;
      }
      continue;
    }
    const kind = field[0];
    if (kind === '?') {
      out.files.push({ path: field.slice(2), kind: 'new', staged: false, untracked: true });
    } else if (kind === '1' || kind === '2' || kind === 'u') {
      const prefix = kind === '1' ? 8 : kind === '2' ? 9 : 10;
      const parts = field.split(' ');
      const xy = parts[1] ?? '..';
      const name = parts.slice(prefix).join(' ');
      let oldPath: string | undefined;
      if (kind === '2') oldPath = fields[++index];
      const code = xy[0] !== '.' ? xy[0]! : xy[1]!;
      out.files.push({
        path: name,
        ...(oldPath !== undefined ? { oldPath } : {}),
        kind: kind === 'u' ? 'conflict' : (KIND[code] ?? 'modified'),
        staged: kind !== 'u' && xy[0] !== '.',
        untracked: false,
      });
    }
  }
  out.branch = headName && headName !== '(detached)' ? headName : null;
  return out;
}

/** `git diff --numstat -z`: counts by the file's new path. A rename is three fields: counts, an empty path, then old and new. */
export function parseNumstatZ(output: string): Map<string, { added: number; removed: number }> {
  const counts = new Map<string, { added: number; removed: number }>();
  const fields = output.split('\0');
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field) continue;
    const tab = field.indexOf('\t');
    const second = field.indexOf('\t', tab + 1);
    if (tab < 0 || second < 0) continue;
    const added = Number(field.slice(0, tab));
    const removed = Number(field.slice(tab + 1, second));
    let name = field.slice(second + 1);
    if (name === '') {
      name = fields[index + 2] ?? '';
      index += 2;
    }
    counts.set(name, { added: Number.isFinite(added) ? added : 0, removed: Number.isFinite(removed) ? removed : 0 });
  }
  return counts;
}

/** Lines in a new file, read by the phone's own list. Large or binary files count as none. */
async function linesIn(file: string): Promise<number> {
  try {
    const bytes = await fs.readFile(file);
    if (bytes.length > 1_000_000 || bytes.subarray(0, 8000).includes(0)) return 0;
    let lines = 0;
    for (const byte of bytes) if (byte === 10) lines += 1;
    return bytes.length && bytes[bytes.length - 1] !== 10 ? lines + 1 : lines;
  } catch {
    return 0;
  }
}

/** Every changed file of a repository, with its status and counts. Untracked folders are listed file by file. */
export async function readGitChanges(rootPath: string): Promise<GitChanges> {
  const [status, unstaged, staged] = await Promise.all([
    runGit(rootPath, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { raw: true }),
    runGit(rootPath, ['diff', '--numstat', '-z'], { raw: true }).catch(() => ''),
    runGit(rootPath, ['diff', '--cached', '--numstat', '-z'], { raw: true }).catch(() => ''),
  ]);
  const parsed = parseStatusV2(status);
  const counts = new Map<string, { added: number; removed: number }>();
  for (const source of [parseNumstatZ(unstaged), parseNumstatZ(staged)]) {
    for (const [name, value] of source) {
      const before = counts.get(name) ?? { added: 0, removed: 0 };
      counts.set(name, { added: before.added + value.added, removed: before.removed + value.removed });
    }
  }
  const files: ChangedPath[] = [];
  for (const file of parsed.files) {
    const own = file.untracked ? { added: await linesIn(path.join(rootPath, file.path)), removed: 0 } : (counts.get(file.path) ?? { added: 0, removed: 0 });
    files.push({ ...file, ...own });
  }
  return { branch: parsed.branch, upstream: parsed.upstream, ahead: parsed.ahead, behind: parsed.behind, files };
}

export interface GitStatusFile {
  status: string;
  path: string;
}

export interface GitStatusSnapshot {
  branch: string | null;
  changedFiles: number;
  stagedFiles: number;
  untrackedFiles: number;
  ahead: number;
  behind: number;
  latestCommit: string;
  files: GitStatusFile[];
  unavailable?: string;
}

async function git(rootPath: string, args: string[]): Promise<string> {
  const result = await execFileAsync('git', hardenGitArgs(['-C', rootPath, ...args]), {
    env: scrubbedChildEnv(process.env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    maxBuffer: 1024 * 1024 * 8,
  });
  return result.stdout.trim();
}

export class GitManager {
  async status(rootPath: string): Promise<GitStatusSnapshot> {
    try {
      await git(rootPath, ['rev-parse', '--is-inside-work-tree']);
      const [branch, porcelain, latestCommit] = await Promise.all([
        git(rootPath, ['branch', '--show-current']).catch(() => 'detached'),
        git(rootPath, ['status', '--porcelain=v1', '--branch']),
        git(rootPath, ['log', '-1', '--pretty=%h %s']).catch(() => ''),
      ]);
      return parseGitStatus(branch || 'detached', porcelain, latestCommit);
    } catch (error) {
      return {
        branch: null,
        changedFiles: 0,
        stagedFiles: 0,
        untrackedFiles: 0,
        ahead: 0,
        behind: 0,
        latestCommit: '',
        files: [],
        unavailable: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async diff(rootPath: string, filePath?: string): Promise<{ diff: string; stagedDiff: string; unavailable?: string }> {
    try {
      await git(rootPath, ['rev-parse', '--is-inside-work-tree']);
      const pathArgs = filePath ? ['--', filePath] : ['--'];
      const [diff, stagedDiff] = await Promise.all([
        git(rootPath, ['diff', ...pathArgs]),
        git(rootPath, ['diff', '--cached', ...pathArgs]),
      ]);
      return { diff, stagedDiff };
    } catch (error) {
      return { diff: '', stagedDiff: '', unavailable: error instanceof Error ? error.message : String(error) };
    }
  }
}

export function parseGitStatus(branch: string, porcelain: string, latestCommit = ''): GitStatusSnapshot {
  const lines = porcelain.split(/\r?\n/).filter(Boolean);
  const branchLine = lines.find((line) => line.startsWith('## ')) ?? '';
  const fileLines = lines.filter((line) => !line.startsWith('## '));
  return {
    branch,
    changedFiles: fileLines.length,
    stagedFiles: fileLines.filter((line) => line[0] !== ' ' && line[0] !== '?').length,
    untrackedFiles: fileLines.filter((line) => line.startsWith('??')).length,
    ahead: Number(branchLine.match(/ahead (\d+)/)?.[1] ?? 0),
    behind: Number(branchLine.match(/behind (\d+)/)?.[1] ?? 0),
    latestCommit,
    files: fileLines.map((line) => ({ status: line.slice(0, 2), path: line.slice(3) })),
  };
}

