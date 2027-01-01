import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { TerminalCommand } from '../terminalPolicy';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// 1 Jan 2027, a real run with three helpers: the agent asked wait_subagents for 300 s and was told after 30 s that it "did not finish".
// The general limit of a tool was shorter than the work the tool offers. The same held for a commit whose hooks take minutes.

let root = '';
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'limits-')); });
afterEach(async () => { vi.useRealTimers(); await rm(root, { recursive: true, force: true }); });

const context = (terminal: TerminalRunner, more: Partial<CodeAgentContext> = {}): CodeAgentContext => ({
  root, runId: 'limits-run', projectId: 'limits', sessionId: 'limits', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
  ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(),
  artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal,
  userRequest: 'Commit it.', scratchFiles: new Set(), ...more,
} as unknown as CodeAgentContext);

describe('a tool is not cut off before the time its own work may take', () => {
  it('wait_subagents waits as long as it was asked to', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const wait = vi.fn((_ids: unknown, options: { timeoutMs: number }) => new Promise((resolve) => { setTimeout(() => resolve({ ok: true, text: `h1 is done (limit ${options.timeoutMs})` }), 200_000); }));
    const call = new ToolExecutor().execute({ id: 'w', name: 'wait_subagents', input: { mode: 'all', timeout_seconds: 300 } }, context(new TerminalRunner(), { helpers: { wait } as never }));
    await vi.waitFor(() => expect(wait).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(210_000);
    expect(await call).toMatchObject({ content: 'h1 is done (limit 300000)' });
  });

  it('a commit gives the project\u2019s hooks minutes, and the tool\u2019s own limit is above that', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.com');
    await writeFile(path.join(root, 'a.txt'), 'one\n');
    await writeFile(path.join(root, '.git/hooks/pre-commit'), '#!/bin/sh\necho checked\n');
    await chmod(path.join(root, '.git/hooks/pre-commit'), 0o755);
    const terminal = new TerminalRunner();
    const limits: number[] = [];
    const real = terminal.runStreaming.bind(terminal);
    terminal.runStreaming = ((command: TerminalCommand, ...rest: unknown[]) => {
      if (command.args?.[0] === 'commit') limits.push(command.timeoutMs ?? 0);
      return (real as (...args: unknown[]) => unknown)(command, ...rest);
    }) as never;
    const result = await new ToolExecutor().execute({ id: 'c', name: 'git_commit', input: { message: 'Add a', files: ['a.txt'] } }, context(terminal));
    expect(result.isError, result.content).toBeFalsy();
    expect(limits).toEqual([600_000]);
    const registry = createDefaultToolRegistry();
    for (const name of ['git_commit', 'create_pull_request', 'read_lints']) expect(registry.get(name)!.timeoutMs, name).toBeGreaterThan(600_000);
  });
});
