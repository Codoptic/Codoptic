import { describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '../toolExecutor';
import { runCommand } from '../tools/terminalTools';
import { readOnlyShellAvailable } from '../sandboxRuntime';

// Nothing runs: the runner is replaced by a stub that records its options and never finishes, so no job completes.
describe('a background run_command gets the same folders and protections as a foreground one', () => {
  const extra = path.join(os.tmpdir(), 'codoptic-extra-dir-test');

  function build(autonomy: string) {
    const runStreaming = vi.fn((..._args: unknown[]) => new Promise<never>(() => {}));
    const ctx = {
      root: process.cwd(),
      runId: undefined,
      autonomy,
      extraDirs: [extra],
      emitRuntime: async () => {},
      emit: () => {},
      ledger: new Map(),
      artifacts: new Map(),
      terminal: { runStreaming },
    } as unknown as CodeAgentContext;
    // The person approves leaving the project, as the foreground path would ask them to.
    const host = {
      decide: () => ({ permission: 'auto' as const, approvalRequired: false, reason: '' }),
      parkApproval: async () => null,
    } as never;
    return { ctx, host, runStreaming };
  }

  it('passes the --add-dir folders to the runner, as the foreground path does', async () => {
    const { ctx, host, runStreaming } = build('auto_safe_tools');
    const call = { id: 'bg1', name: 'run_command', input: { command: 'ls', cwd: extra, background: true } } as ToolCall;
    await runCommand(host, call, ctx);
    expect(runStreaming).toHaveBeenCalledTimes(1);
    // Argument order of TerminalRunner.runStreaming: (command, cwd, onChunk, signal, options).
    const runOptions = runStreaming.mock.calls[0]![4] as Record<string, unknown>;
    expect(runOptions.extraDirs).toEqual([extra]);
    expect(runOptions.protectProject).toBe(true);
  });

  it('runs approved inline code offline in the background, as the foreground form does', async () => {
    const { ctx, host, runStreaming } = build('auto_safe_tools');
    const call = { id: 'bg2', name: 'run_command', input: { command: 'node -e "console.log(1)"', cwd: extra, background: true } } as ToolCall;
    await runCommand(host, call, ctx);
    const runOptions = runStreaming.mock.calls[0]![4] as Record<string, unknown>;
    expect(Boolean(runOptions.offline)).toBe(readOnlyShellAvailable());
  });
});
