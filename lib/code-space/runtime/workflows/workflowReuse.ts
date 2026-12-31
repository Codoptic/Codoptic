import { gitIn } from '../mergeFiles';

/**
 * When a finished step may be reused on resume. A saved step keeps the project's commit and the model the run asked for. A step
 * saved on another commit or model runs again, and the run says why, unless its work is already in the project: that step is kept,
 * so nothing that was merged is made again.
 */

/** The commit a project folder is on, or '' when it is not a git folder or has no commit yet. */
export function commitOf(root: string): string {
  const head = gitIn(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  return head.status === 0 ? (head.stdout ?? '').trim() : '';
}

export interface RunEnvironment {
  commit: string;
  model: string;
}

/**
 * Why a saved step runs again, from the commit or model it was saved with. Null when they match, or when the record predates them.
 * A project commit that is one of this run's own merge commits does not count as a change: the run made it, not the person.
 */
export function envChangeReason(saved: { commit?: string; model?: string }, now: RunEnvironment, ownCommits: ReadonlySet<string> = new Set()): string | null {
  if (saved.commit !== undefined && saved.commit !== now.commit && !ownCommits.has(now.commit)) return 'the project changed since it last ran';
  if (saved.model !== undefined && saved.model !== now.model) return 'the model changed since it last ran';
  return null;
}
