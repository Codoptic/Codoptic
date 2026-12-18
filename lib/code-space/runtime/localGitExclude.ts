import { promises as fs } from 'node:fs';
import path from 'node:path';

/** Folders the agent keeps inside the user's repository (run artifacts, knowledge-graph cache). */
const AGENT_STATE_DIRS = ['.agent/', '.codoptic-cache/'];

/**
 * Keep the agent's own state out of the user's `git status` and out of their commits without touching
 * a committed `.gitignore`: append to the repository-local `.git/info/exclude`. Only a plain `.git`
 * directory is handled (a worktree's `.git` file is left alone). Never throws; this is housekeeping.
 */
export async function ensureAgentStateExcluded(root: string): Promise<boolean> {
  try {
    const gitDir = path.join(root, '.git');
    if (!(await fs.stat(gitDir)).isDirectory()) return false;
    const excludePath = path.join(gitDir, 'info', 'exclude');
    const current = await fs.readFile(excludePath, 'utf8').catch(() => '');
    const present = new Set(current.split(/\r?\n/).map((line) => line.trim()));
    const missing = AGENT_STATE_DIRS.filter((entry) => !present.has(entry) && !present.has(entry.replace(/\/$/, '')));
    if (!missing.length) return false;
    await fs.mkdir(path.dirname(excludePath), { recursive: true });
    const prefix = current && !current.endsWith('\n') ? '\n' : '';
    await fs.appendFile(excludePath, `${prefix}# Codoptic agent state (added automatically)\n${missing.join('\n')}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}
