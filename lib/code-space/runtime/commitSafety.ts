import { AGENT_STATE_DIRS } from './localGitExclude';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { containsCredential } from '@/lib/security/secrets';
import { isSecretFilePath } from './repoMap';

/**
 * The first line of a file an independent check writes for one run and removes after it. The text must match GO_MARK in
 * independentTests/testBench.ts; a crash can leave such a file behind, and it is never the person's work.
 */
export const CHECK_PROBE_MARK = '// codoptic-independent-probe';
const CHECK_PROBE_NAME = /^(?:codoptic_show_test\.go|codoptic_independent_.*_test\.go)$/;

/** A check's temporary file: named as one, and marked on its first line. A file of the person's own with the same name is not one. */
export function isCheckProbe(relativePath: string, fullPath: string): boolean {
  const name = path.basename(relativePath);
  if (!CHECK_PROBE_NAME.test(name)) return false;
  try {
    return readFileSync(fullPath, 'utf8').slice(0, 200).split('\n', 1)[0]!.startsWith(CHECK_PROBE_MARK);
  } catch {
    return false;
  }
}

/** Only the start of a file is read: a credential is written near the top, and a large file is not read whole. */
const READ_LIMIT = 256 * 1024;

export interface ExcludedFile { path: string; why: string }
export interface CommitPlan {
  files: string[];
  /** Changed files left out because they look like secrets. Named in the result, so the person can see what was kept back. */
  excluded: ExcludedFile[];
  error?: string;
}

/** Whether a file's start holds a credential. Binary files and files that cannot be read are not judged. */
export function holdsCredential(fullPath: string): boolean {
  try {
    const head = readFileSync(fullPath).subarray(0, READ_LIMIT);
    if (head.subarray(0, 8000).includes(0)) return false;
    return containsCredential(head.toString('utf8'));
  } catch {
    return false;
  }
}

/**
 * The files a commit of `dir` may stage: every changed or new file, minus the ones that look like secrets by name or by
 * content. A caller that names its files chose them, so those are staged as given and not checked. `leaveOut` takes
 * pathspecs such as dependency links, which are never committed.
 */
export function planCommit(dir: string, options: { explicit?: string[]; leaveOut?: string[] } = {}): CommitPlan {
  if (options.explicit?.length) return { files: [...new Set(options.explicit)], excluded: [] };
  const listed = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all', '--', '.', ...(options.leaveOut ?? [])], { cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (listed.status !== 0) return { files: [], excluded: [], error: (listed.stderr || 'git status failed').split('\n')[0] };
  const fields = listed.stdout.split('\0');
  const changed: string[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (!field || field.length < 4) continue;
    changed.push(field.slice(3));
    // A rename or copy is followed by its old path, which is not a file to stage.
    if (field[0] === 'R' || field[0] === 'C') index += 1;
  }
  const files: string[] = [];
  const excluded: ExcludedFile[] = [];
  for (const file of changed) {
    // Transcripts and caches of Codoptic itself, whatever the repository's own ignore rules say.
    if (AGENT_STATE_DIRS.some((own) => file.startsWith(own))) continue;
    // A check's temporary file is not work to commit, and is not named as a secret either.
    if (isCheckProbe(file, path.join(dir, file))) continue;
    if (isSecretFilePath(file)) excluded.push({ path: file, why: 'its name looks like a secret file' });
    else if (holdsCredential(path.join(dir, file))) excluded.push({ path: file, why: 'it holds what looks like a credential' });
    else files.push(file);
  }
  return { files, excluded };
}

/** The message the result gives for files kept back. Empty when none were. */
export function describeExcluded(excluded: ExcludedFile[]): string {
  if (!excluded.length) return '';
  return `Left out, because they look like secrets: ${excluded.map((item) => `${item.path} (${item.why})`).join('; ')}. To commit one on purpose, name it in files.`;
}
