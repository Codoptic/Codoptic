import { addWorktree, removeWorktree } from '../worktreeManager';
import { combineBranches, type BaseSource, type BaseStart } from './workflowBase';
import { runCommandCheck, type CommandCheckInput, type CommandCheckOutcome } from './workflowCommandCheck';

/**
 * The copies a command check runs in: a fresh worktree of a step's branch (or of the project's last commit), removed afterwards.
 * Kept apart from the engine so the engine can be tested without git.
 */

export type CheckCopy = { ok: true; dir: string; release: () => void } | { ok: false; reason: string };

export interface WorkflowCheckDeps {
  /** A copy of the project at a branch, or at its last commit when `ref` is undefined. */
  copy: (root: string, ref: string | undefined, label: string) => CheckCopy;
  /** The several branches a run's writing steps made, combined into one start, as a step's copy is. */
  combine: (root: string, runId: string, sources: BaseSource[]) => BaseStart;
  run: (input: CommandCheckInput) => Promise<CommandCheckOutcome>;
}

let copies = 0;

export const defaultWorkflowCheckDeps: WorkflowCheckDeps = {
  copy: (root, ref, label) => {
    copies += 1;
    const id = `check-${label.replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}-${copies}-${Date.now().toString(36)}`;
    const made = addWorktree(root, id, ref ?? 'HEAD');
    if (!made.ok) return { ok: false, reason: made.output.split('\n')[0]?.slice(0, 160) ?? 'git refused it' };
    return { ok: true, dir: made.path, release: () => void removeWorktree(root, id) };
  },
  combine: (root, runId, sources) => combineBranches(root, runId, sources),
  run: (input) => runCommandCheck(input),
};
