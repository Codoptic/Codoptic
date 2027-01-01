import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { claimAsRun } from './conversationFixtures';

// Timing only, run on demand: CODOPTIC_PERF=1 vitest run <this file>. Prints the times; asserts nothing about them.
const enabled = process.env.CODOPTIC_PERF === '1';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const context = (root: string, sessionId: string, runId: string): CodeAgentContext => ({
  root, runId, projectId: 'perf', sessionId, autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
  ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(['f0.txt', 'f1.txt', 'kept.txt']),
  artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  userRequest: 'Change the text.', scratchFiles: new Set(),
} as unknown as CodeAgentContext);

describe.skipIf(!enabled)('timing of ordinary calls (on demand)', () => {
  it('one ordinary edit call in a 20,000-file repository, and 300 files committed, changed and committed again', async () => {
    const stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-perf-state-'));
    process.env.CODOPTIC_STATE_DIR = stateDir;
    const root = await mkdtemp(path.join(process.cwd(), '.tmp-perf-'));
    try {
      git(root, 'init', '-q', '-b', 'main');
      const big = Array.from({ length: 20000 }, (_, i) => `d${i % 100}/f${i}.txt`);
      for (const file of big) {
        await mkdir(path.join(root, path.dirname(file)), { recursive: true });
        await writeFile(path.join(root, file), `line ${file}\n`, 'utf8');
      }
      await writeFile(path.join(root, 'f0.txt'), 'edit me\n', 'utf8');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'base');
      const executor = new ToolExecutor();
      const ctx = context(root, 'perf-conv', 'perf-run');
      const edit: ToolCall = { id: 'e', name: 'edit_file', input: { edits: [{ path: 'f0.txt', search: 'edit me', replace: 'edited', reason: 'timing' }] } };
      ctx.readFiles.add('f0.txt');
      const started = performance.now();
      const result = await executor.execute(edit, ctx);
      const editMs = performance.now() - started;
      expect(result.isError).toBeFalsy();

      const many = Array.from({ length: 300 }, (_, i) => `many/m${i}.txt`);
      await mkdir(path.join(root, 'many'), { recursive: true });
      for (const file of many) await writeFile(path.join(root, file), `new ${file}\n`, 'utf8');
      const manyCtx = context(root, 'perf-many', 'perf-many-run');
      claimAsRun(manyCtx, root, many);
      const commitCall = (message: string): ToolCall => ({ id: 'c', name: 'git_commit', input: { message } });
      const t0 = performance.now();
      const first = await executor.execute(commitCall('add many'), manyCtx);
      for (const file of many) await writeFile(path.join(root, file), `changed ${file}\n`, 'utf8');
      claimAsRun(manyCtx, root, many);
      const second = await executor.execute(commitCall('change many'), manyCtx);
      const manyMs = performance.now() - t0;
      expect(first.isError).toBeFalsy();
      expect(second.isError).toBeFalsy();
      process.stdout.write(`\nPERF 20,000-file repo, one ordinary edit_file call: ${editMs.toFixed(0)} ms\nPERF 300 files: commit, change, commit again: ${manyMs.toFixed(0)} ms\n`);
    } finally {
      delete process.env.CODOPTIC_STATE_DIR;
      await rm(root, { recursive: true, force: true });
      await rm(stateDir, { recursive: true, force: true });
    }
  }, 600_000);
});
