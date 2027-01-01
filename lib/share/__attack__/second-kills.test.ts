// @vitest-environment node
/**
 * Second attack, part A (kills): a child process writes links, comments and copies; the test kills it with SIGKILL at a random
 * moment, 20 times, and checks the files after each kill. Only the test's own child is killed, by its recorded pid.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SCRATCH = path.join(process.env.ATTACK_SCRATCH ?? os.tmpdir(), 'k');
const WORKTREE = path.resolve(import.meta.dirname, '../../..');
const DESIGN = '5'.repeat(16);
let state = "";
const LOG: string[] = [];

function check(): string {
  const share = path.join(state, 'share');
  const problems: string[] = [];
  let records: Record<string, { endedAt: number | null }> = {};
  try {
    records = JSON.parse(readFileSync(path.join(share, 'links.json'), 'utf8'));
  } catch (error) {
    problems.push(`links.json does not parse: ${error instanceof Error ? error.message : error}`);
  }
  const open = Object.entries(records).filter(([, r]) => r.endedAt === null);
  const noCopy = open.filter(([id]) => !existsSync(path.join(share, id, 'snapshot.json'))).length;
  const tmp = existsSync(share) ? readdirSync(share).filter((n) => n.endsWith('.tmp')).length : 0;
  let torn = 0;
  let comments = 0;
  for (const [id] of Object.entries(records)) {
    const file = path.join(share, id, 'comments.jsonl');
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      comments += 1;
      try {
        JSON.parse(line);
      } catch {
        torn += 1;
      }
    }
  }
  const folders = existsSync(share) ? readdirSync(share).filter((n) => n.length === 43).length : 0;
  const orphanFolders = existsSync(share) ? readdirSync(share).filter((n) => n.length === 43 && !(n in records)).length : 0;
  return `links ${Object.keys(records).length}, open ${open.length} (open with no copy ${noCopy}), leftover .tmp ${tmp}, comments ${comments} (torn ${torn}), folders ${folders}, folders with no record ${orphanFolders}${problems.length ? '; ' + problems.join('; ') : ''}`;
}

describe('second attack A: 20 kills while links, comments and copies are written', () => {
  it('each kill leaves links.json readable', async () => {
    state = mkdtempSync(path.join(SCRATCH, "kills-"));
    expect(state.startsWith(SCRATCH)).toBe(true);
    mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
    writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
    const env = { ...process.env, CODOPTIC_STATE_DIR: state };
    let unreadable = 0;
    for (let i = 1; i <= 20; i++) {
      const child: ChildProcess = spawn(path.join(WORKTREE, 'node_modules/.bin/tsx'), [path.join(WORKTREE, 'lib/share/__attack__/second-kill-child.ts')], { cwd: WORKTREE, env, stdio: 'ignore', detached: true });
      const pid = child.pid;
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      await new Promise((r) => setTimeout(r, 100 + Math.floor(Math.random() * 800)));
      // tsx starts the script in a grandchild: the whole group (this child's own group) is killed, not only the tsx pid.
      if (pid) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // The group is already gone.
        }
      }
      await exited;
      const status = check();
      if (status.includes('does not parse')) unreadable += 1;
      LOG.push(`kill ${i} (pid ${pid}): ${status}`);
    }
    LOG.push(`unreadable links.json after kills: ${unreadable} of 20`);
    expect(unreadable).toBe(0);
  }, 240_000);
});

afterAll(() => {
  if (state) rmSync(state, { recursive: true, force: true });
  mkdirSync(SCRATCH, { recursive: true });
  writeFileSync(path.join(SCRATCH, 'second-kills.results.txt'), LOG.join('\n') + '\n');
});
