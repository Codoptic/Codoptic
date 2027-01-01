import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';

/**
 * Where Codoptic keeps its own state (trust, approvals, goals, improve measures). Set by CODOPTIC_STATE_DIR, or the default
 * ~/.codoptic. The shell sandbox and the edit tools both refuse writes here, so the agent cannot change its own measures or trust.
 */
export function configuredStateDirs(): string[] {
  const dir = process.env.CODOPTIC_STATE_DIR?.trim();
  return dir ? [path.resolve(dir)] : [];
}

/** The state folders the edit tools must never write, whichever is in use: the default one always, and the configured one too. */
export function stateFolderRoots(): string[] {
  return [path.resolve(os.homedir(), '.codoptic'), ...configuredStateDirs()];
}

function real(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * The copy of a project that `dir` is, or sits in: a conversation or a helper with its own copy works in
 * <state>/<project>/worktrees/<id>. That one folder is its project, so it is open to it while the rest of the state folder is not.
 * A goal's check beside the work runs in <state>/<project>/checks/beside-<run>: a build or an install writes there, so it is open too.
 * Null for every other folder, the state folder itself and the folder of all copies included.
 */
export function ownCopyOf(dir: string): string | null {
  const base = real(projectStateBase());
  const parts = path.relative(base, real(dir)).split(path.sep);
  if (parts.length < 3 || parts[0] === '..' || path.isAbsolute(parts[0]!)) return null;
  if (parts[1] !== 'worktrees' && !(parts[1] === 'checks' && parts[2]!.startsWith('beside-'))) return null;
  return path.join(base, parts[0]!, parts[1]!, parts[2]!);
}
