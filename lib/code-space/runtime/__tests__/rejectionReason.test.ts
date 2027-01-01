import { DECLINED_REASON } from '@/lib/code-space/approvalKinds';
import { afterEach, describe, expect, it } from 'vitest';
import { recordRejectionReason, resetPendingApprovals, resolveApproval } from '../pendingToolApproval';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

// A person who rejects a call can say why. The reason reaches the model word for word in the refused result, so it
// does not repeat the call; without a reason the refusal still says it was the person's decision, not a failure.

afterEach(() => resetPendingApprovals());

function makeContext(): CodeAgentContext {
  const events: AgentSSEEvent[] = [];
  return {
    root: process.cwd(),
    runId: 'run-reject',
    projectId: 'proj-reject',
    sessionId: 'sess-reject',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

async function rejectWith(toolCallId: string, reason?: string) {
  const executor = new ToolExecutor();
  const call = { id: toolCallId, name: 'run_command', input: { command: 'echo hi' } };
  const pending = executor.parkApproval(call, makeContext(), 'run_command', 'Needs approval');
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (reason !== undefined) recordRejectionReason(toolCallId, reason);
  resolveApproval(toolCallId, 'rejected');
  return pending;
}

describe('a rejected call returns the reason the person wrote', () => {
  it('gives the reason verbatim and says it was not a tool failure', async () => {
    const result = await rejectWith('rj-1', 'Use the existing helper,\nnot a new one.');
    expect(result).not.toBeNull();
    expect(result!.refused).toBe('rejected');
    expect(result!.content).toContain('They wrote:\nUse the existing helper,\nnot a new one.\n');
    expect(result!.content).toMatch(/not a tool failure/);
  });

  it('without a reason, says only that it was declined, and not a failure', async () => {
    const result = await rejectWith('rj-2');
    expect(result!.content).toBe('User rejected run_command. This is their decision, not a tool failure: change approach. The same call will not be put to them again unless they write to you.');
  });

  it('does not blame the person for a step a headless run turned down by itself', async () => {
    const result = await rejectWith('rj-headless', DECLINED_REASON);
    expect(result!.content).toBe(`run_command did not run. ${DECLINED_REASON}`);
    expect(result!.content).not.toMatch(/User rejected|They wrote/);
  });

  it('forgets the reason once it has been given', async () => {
    await rejectWith('rj-3', 'first');
    const again = await rejectWith('rj-3');
    expect(again!.content).not.toContain('first');
  });
});
