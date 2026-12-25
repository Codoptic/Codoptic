import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/**
 * Where the Code agent keeps its own state for a project: run plans and status, saved command logs,
 * todo lists, worktrees, browser screenshots and memory backups.
 *
 * Root Cause vs Logic: this used to live in the repository under .agent/. Git ignored it, but plain
 * grep, file listings and search tools still saw it, so a rename left the old name in saved run
 * plans and a user searching their code found the agent's logs. Like Claude Code (~/.claude/projects),
 * it now lives outside the repository, one folder per project. Files the user writes (.agent/hooks.json,
 * .agent/environment.json, .agent/skills, plans under .agent/plans) stay in the repository.
 *
 * CODOPTIC_STATE_DIR moves the whole tree (tests point it at a temporary folder).
 */
/** The folder that holds every project's state folder. Scheduled runs read it to find each project's schedules. */
export function projectStateBase(): string {
  return process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects');
}

export function projectStateDir(projectRoot: string): string {
  const base = projectStateBase();
  const resolved = path.resolve(projectRoot);
  const slug = resolved.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(-60) || 'root';
  const hash = createHash('sha256').update(resolved).digest('hex').slice(0, 10);
  return path.join(base, `${slug}-${hash}`);
}

/** A folder inside the project's state directory, e.g. projectStatePath(root, 'runs', runId). */
export function projectStatePath(projectRoot: string, ...parts: string[]): string {
  return path.join(projectStateDir(projectRoot), ...parts);
}
