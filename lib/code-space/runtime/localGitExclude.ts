import { promises as fs } from 'node:fs';
import path from 'node:path';

const HEADER = '# Codoptic agent state (added automatically)';

/**
 * Folders the agent keeps inside the user's repository and that git should ignore. Plan threads hold
 * transcripts, so they stay out of commits. `.agent/plans/` is deliberately NOT here: plans are meant to
 * travel with the repository (audit PL-4). `.codoptic-cache/` holds run artifacts and the knowledge graph.
 */
const AGENT_STATE_DIRS = ['.agent/plan-threads/', '.codoptic-cache/'];

/** Earlier versions excluded all of `.agent/`, which also hid plans. That line is removed when found. */
const LEGACY_AGENT_DIR = '.agent/';

/**
 * Keep the agent's own state out of the user's `git status` and out of their commits without touching
 * a committed `.gitignore`: maintain a block in the repository-local `.git/info/exclude`. Only a plain
 * `.git` directory is handled (a worktree's `.git` file is left alone). Never throws; this is housekeeping.
 */
export async function ensureAgentStateExcluded(root: string): Promise<boolean> {
  try {
    const gitDir = path.join(root, '.git');
    if (!(await fs.stat(gitDir)).isDirectory()) return false;
    const excludePath = path.join(gitDir, 'info', 'exclude');
    const current = await fs.readFile(excludePath, 'utf8').catch(() => '');
    const lines = current.split(/\r?\n/);

    // Migrate: drop the legacy `.agent/` line only when it is the one this helper wrote, directly under its header.
    const migrated: string[] = [];
    let changed = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      if (line.trim() === LEGACY_AGENT_DIR && i > 0 && (lines[i - 1] ?? '').trim() === HEADER) {
        changed = true;
        continue;
      }
      migrated.push(line);
    }

    const present = new Set(migrated.map((line) => line.trim()));
    const missing = AGENT_STATE_DIRS.filter((entry) => !present.has(entry) && !present.has(entry.replace(/\/$/, '')));
    if (!changed && !missing.length) return false;

    await fs.mkdir(path.dirname(excludePath), { recursive: true });
    if (changed) {
      const kept = migrated.join('\n').replace(/\n+$/, '\n');
      await fs.writeFile(excludePath, kept, 'utf8');
    }
    if (missing.length) {
      const text = await fs.readFile(excludePath, 'utf8').catch(() => '');
      const prefix = text && !text.endsWith('\n') ? '\n' : '';
      const header = text.includes(HEADER) ? '' : `${HEADER}\n`;
      await fs.appendFile(excludePath, `${prefix}${header}${missing.join('\n')}\n`, 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}
