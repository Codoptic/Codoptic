import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/code-space/tool-calls/[toolCallId]/approve/route';
import { TERMINAL_APPROVAL_HEADER, enableTerminalApproval, readTerminalApprovalSecret } from '@/lib/security/terminalApproval';
import { listParkedToolCalls, resetPendingApprovals } from '../pendingToolApproval';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';

// `codoptic approve <run> --for-run` sends scope "session" from the terminal. The same step asked again in that run must not be put to the
// person a second time; another run, or another command in the same run, still asks.
let dir = '';
let saved: string | undefined;
let asked: string[] = [];

function context(runId: string): CodeAgentContext {
  return {
    root: dir, runId, projectId: 'p', sessionId: 's', autonomy: 'approval_required', approvalTimeoutMs: 10_000,
    emit: () => {}, emitRuntime: async (type: string, payload: { toolCallId?: string }) => { if (type === 'tool.approval.required') asked.push(String(payload.toolCallId)); },
    ledger: new Map(), registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

const answer = (id: string, body: object) =>
  POST(new Request(`http://localhost/api/code-space/tool-calls/${id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json', [TERMINAL_APPROVAL_HEADER]: readTerminalApprovalSecret() }, body: JSON.stringify(body) }), { params: Promise.resolve({ toolCallId: id }) });

const waitUntilParked = async (id: string) => {
  for (let i = 0; i < 200 && !listParkedToolCalls('run-a').some((call) => call.toolCallId === id) && !listParkedToolCalls('run-b').some((call) => call.toolCallId === id); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

beforeEach(() => {
  saved = process.env.CODOPTIC_STATE_DIR;
  dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codoptic-for-run-')));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  enableTerminalApproval();
  resetPendingApprovals();
  asked = [];
});
afterEach(() => {
  resetPendingApprovals();
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  rmSync(dir, { recursive: true, force: true });
});

describe('--for-run: the same step is not asked twice in that run', () => {
  it('allows the identical step again in the run, and asks for a different command or another run', async () => {
    const executor = new ToolExecutor();
    const a = context('run-a');
    const first = executor.parkApproval({ id: 'call-1', name: 'run_command', input: { command: 'npm test' } }, a, 'run_command', 'Run npm test', {});
    await waitUntilParked('call-1');
    expect((await answer('call-1', { scope: 'session' })).status).toBe(200);
    expect(await first).toBeNull();

    expect(await executor.parkApproval({ id: 'call-2', name: 'run_command', input: { command: 'npm test' } }, a, 'run_command', 'Run npm test', {})).toBeNull();
    expect(asked).toEqual(['call-1']);

    const other = executor.parkApproval({ id: 'call-3', name: 'run_command', input: { command: 'npm publish' } }, a, 'run_command', 'Run npm publish', {});
    await waitUntilParked('call-3');
    expect(asked).toEqual(['call-1', 'call-3']);
    await answer('call-3', { scope: 'once' });
    await other;

    const b = context('run-b');
    const elsewhere = executor.parkApproval({ id: 'call-4', name: 'run_command', input: { command: 'npm test' } }, b, 'run_command', 'Run npm test', {});
    await waitUntilParked('call-4');
    expect(asked).toEqual(['call-1', 'call-3', 'call-4']);
    await answer('call-4', { scope: 'once' });
    await elsewhere;
  });
});
