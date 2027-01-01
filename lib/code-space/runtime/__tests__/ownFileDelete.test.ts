// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { loadFileCheckpoint, restoreFileCheckpoint } from '../checkpointManager';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { absentDeletions, missingFolder } from '../tools/terminalTools';

// Decided with the user, 26 December 2026: only a big deletion asks. A small one inside the project (smallDeletion.ts) goes ahead with a
// copy kept, whoever made the files. One that is large, outside the project, or cannot be told beforehand still asks.
describe('deleting files', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(process.cwd(), '.tmp-own-delete-'));
    for (const [file, text] of Object.entries({ 'src/keep.mjs': 'keep\n', 'dbg.mjs': 'mine\n', 'scratch/a.mjs': 'a\n', 'scratch/b/c.mjs': 'c\n', 'mixed/mine.mjs': 'm\n', 'mixed/old.mjs': 'old\n', 'staged.mjs': 's\n' })) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q');
    git('add', 'src/keep.mjs', 'staged.mjs');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const entry = (afterContent: string, existedBefore = false) => ({ beforeContent: '', afterContent, deleted: false, existedBefore });
  const context = (extra = {}) => ({
    root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: vi.fn(), emitRuntime: vi.fn(async () => undefined),
    ledger: new Map(Object.entries({ 'dbg.mjs': entry('mine\n'), 'scratch/a.mjs': entry('a\n'), 'scratch/b/c.mjs': entry('c\n'), 'mixed/mine.mjs': entry('m\n'), 'staged.mjs': entry('s\n'), 'mixed/old.mjs': entry('old\n', true), 'link/x.mjs': entry('x') })),
    proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), ...extra,
  }) as unknown as CodeAgentContext;
  /** True when it ran without asking. */
  const runs = async (command: string, ctx = context()) => {
    const executor = new ToolExecutor();
    const asked = vi.spyOn(executor as never as { parkApproval: () => Promise<unknown> }, 'parkApproval').mockResolvedValue({ content: 'asked', isError: true });
    await executor.execute({ id: 'c', name: 'run_command', input: { command } } as ToolCall, ctx);
    return asked.mock.calls.length === 0;
  };
  const exists = (rel: string) => stat(path.join(root, rel)).then(() => true, () => false);

  it('removes its own files and folders without asking, and can put them back', async () => {
    const ctx = context();
    expect(await runs('rm -f dbg.mjs && rm -rf scratch && echo gone', ctx)).toBe(true);
    expect([await exists('dbg.mjs'), await exists('scratch')]).toEqual([false, false]);
    const kept = await loadFileCheckpoint(ctx.checkpoints[0]!.snapshotRef);
    await restoreFileCheckpoint(root, kept);
    expect([await exists('dbg.mjs'), await exists('scratch/b/c.mjs')]).toEqual([true, true]);
  });

  it.each(['rm -f src/keep.mjs', 'rm -f staged.mjs', 'rm -rf mixed', 'rm -f dbg.mjs src/keep.mjs'])('removes a few older files without asking, and can put them back: %s', async (command) => {
    const ctx = context();
    expect(await runs(command, ctx)).toBe(true);
    const names = ['src/keep.mjs', 'staged.mjs', 'mixed/old.mjs', 'dbg.mjs'];
    expect((await Promise.all(names.map(exists))).includes(false)).toBe(true);
    for (const point of ctx.checkpoints) await restoreFileCheckpoint(root, await loadFileCheckpoint(point.snapshotRef));
    expect(await Promise.all(names.map(exists))).toEqual([true, true, true, true]);
  });

  it.each(['rm -rf .', 'rm -f dbg*.mjs', 'rm -f "$F"', 'rm -f ../other.mjs', 'mv src/keep.mjs dbg.mjs && rm -f dbg.mjs'])('still asks for: %s', async (command) => {
    expect(await runs(command)).toBe(false);
    expect(await exists('src/keep.mjs')).toBe(true);
  });

  it('does not ask about a file that is not there, or that the line itself makes', async () => {
    const ctx = context();
    expect(await runs('rm -f out.json && echo made > out.json && rm -f out.json', ctx)).toBe(true);
    expect(await exists('out.json')).toBe(false);
    // Something the person had may be put there first, and then it would be lost.
    expect(absentDeletions('git checkout other -- out.json; rm -f out.json', root, root).size).toBe(0);
    expect(absentDeletions('mv src/keep.mjs out.json && rm -f out.json', root, root).size).toBe(0);
    expect([...absentDeletions('rm -f out.json ../o.json out*.json dbg.mjs', root, root)]).toEqual(['out.json']);
    expect(absentDeletions('rm -f .git/x', root, root).size).toBe(0);
  });

  it('asks when the way there leaves the project through a link', async () => {
    const outside = await mkdtemp(path.join(process.cwd(), '.tmp-own-outside-'));
    await writeFile(path.join(outside, 'x.mjs'), 'x');
    await symlink(outside, path.join(root, 'link'));
    expect(await runs('rm -f link/x.mjs')).toBe(false);
    expect(await runs('rm -f link/none.mjs')).toBe(false);
    await rm(outside, { recursive: true });
  });

  it('asks for a helper outside its own folders', async () => {
    expect(await runs('rm -f dbg.mjs', context({ isSubagent: true, writeAllowlist: ['.agent/tests/'] }))).toBe(false);
  });

  // The mission rerun waited for a person over `cd /workspace`, a folder that does not exist here.
  it('answers a cd to a folder that is not there at once, without asking', async () => {
    expect(missingFolder('cd /workspace-not-here 2>/dev/null || cd "$(pwd)"; ls')).toBe('/workspace-not-here');
    expect(missingFolder('cd /tmp && ls')).toBeNull();
    expect(missingFolder('echo "cd /nope"')).toBeNull();
    const result = await new ToolExecutor().execute({ id: 'c', name: 'run_command', input: { command: 'cd /workspace-not-here; ls' } } as ToolCall, context());
    expect(result.content).toContain(`The project is ${root}`);
  });
});
