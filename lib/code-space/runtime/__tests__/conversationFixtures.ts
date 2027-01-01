import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { CodeAgentContext } from '../tools/context';

/**
 * Records in the run's ledger the files a conversation wrote, as an edit would: what the file held before it first changed
 * (HEAD, when committed) and what it holds now. git_commit takes only files the conversation wrote, so a fixture that
 * makes a change must claim it, the same way the edit tools do.
 */
export function claimAsRun(ctx: CodeAgentContext, root: string, files: string[]): void {
  for (const file of files) {
    let before: string | null = null;
    try {
      before = execFileSync('git', ['show', `HEAD:${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      before = null;
    }
    const present = existsSync(path.join(root, file));
    ctx.ledger.set(file, {
      beforeContent: before ?? '',
      afterContent: present ? readFileSync(path.join(root, file), 'utf8') : '',
      deleted: !present,
      existedBefore: before !== null,
    });
  }
}
