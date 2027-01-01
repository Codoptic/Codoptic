import { describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

/** The executor at full access, with what it asked. An approval nobody answers lapses after 20 ms. */
function fullAccess() {
  const asked: string[] = [];
  const ctx = {
    root: process.cwd(), runId: `run-${Math.random()}`, projectId: 'p', sessionId: 's', autonomy: 'full_access_local', approvalTimeoutMs: 20,
    emit: () => {}, emitRuntime: async (type: string, payload: { tool?: string }) => { if (type === 'tool.approval.required') asked.push(String(payload.tool)); },
    ledger: new Map(), registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
  return { asked, ctx, executor: new ToolExecutor() };
}
const call = (name: string): ToolCall => ({ id: `c-${Math.random()}`, name, input: {} });

describe('at full access', () => {
  it('a paid picture still asks', async () => {
    const { asked, ctx, executor } = fullAccess();
    const stopped = await executor.freeRouterHost.gate(call('image_gen'), ctx, 'image_gen', 'Paid picture: estimated cost $0.04.', { everyTime: true, always: true });
    expect(asked).toEqual(['image_gen']);
    expect(stopped?.isError).toBe(true);
  });

  it('a step that is only asked each time at lower levels does not ask: an app on this Mac, another run', async () => {
    const { asked, ctx, executor } = fullAccess();
    expect(await executor.parkApproval(call('computer'), ctx, 'computer', 'Use Notes', { everyTime: true })).toBeNull();
    expect(await executor.parkApproval(call('start_run'), ctx, 'start_run', 'Start another run', { everyTime: true })).toBeNull();
    expect(asked).toEqual([]);
  });
});
