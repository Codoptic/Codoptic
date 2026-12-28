import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_EVENTS, loadUserHooks, runNotificationHooks, runPermissionRequestHooks, unrunHookEvents } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { resetPendingApprovals } from '../pendingToolApproval';

// Claude Code PermissionRequest and Notification: a trusted hook can deny a permission question, and a Notification hook
// can run when that question is shown. An allow from a hook does not skip Codoptic's own approval.

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-perm-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-perm-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  await mkdir(path.join(repo, '.agent'), { recursive: true });
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  resetPendingApprovals();
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function trusted(hooks: unknown) {
  await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks }), 'utf8');
  const first = await loadUserHooks(repo);
  await grantHookTrust(repo, first.pinned!.digest);
  return loadUserHooks(repo);
}

const ask = { runId: 'r', tool: 'run_command', toolInput: { command: 'rm -rf node_modules' } };

describe('PermissionRequest and Notification', () => {
  it('are known events that run', () => {
    expect(HOOK_EVENTS).toEqual(expect.arrayContaining(['PermissionRequest', 'Notification']));
    expect(unrunHookEvents({ hooks: { PermissionRequest: [{ command: 'true' }], Notification: [{ command: 'true' }] } })).toEqual([]);
  });

  it('denies when a PermissionRequest hook returns deny, and leaves an allow to Codoptic', async () => {
    const deny = await trusted({ PermissionRequest: [{ command: `echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"do not delete node_modules"}}}'` }] });
    expect(await runPermissionRequestHooks(deny, { ...ask, root: repo })).toEqual({ deny: true, reason: 'do not delete node_modules' });
    const allow = await trusted({ PermissionRequest: [{ command: `echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'` }] });
    expect(await runPermissionRequestHooks(allow, { ...ask, root: repo })).toEqual({ deny: false });
  });

  it('runs a Notification hook for a permission prompt and ignores its exit code', async () => {
    const marker = path.join(repo, 'notified');
    const config = await trusted({ Notification: [{ matcher: 'permission_prompt', command: `touch ${marker}; exit 7` }] });
    await runNotificationHooks(config, { root: repo, runId: 'r', type: 'permission_prompt', message: 'run_command needs approval' });
    const { stat } = await import('node:fs/promises');
    await expect(stat(marker)).resolves.toBeTruthy();
  });

  it('refuses the parked call when a PermissionRequest hook denies it, and still asks when the hook allows', async () => {
    const deny = await trusted({ PermissionRequest: [{ command: `echo '{"hookSpecificOutput":{"decision":{"behavior":"deny","message":"blocked by hook"}}}'` }] });
    const executor = new ToolExecutor();
    const ctx = {
      root: repo, runId: 'run-perm', projectId: 'p', sessionId: 's', autonomy: 'approval_required', emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
      checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
      userHooks: deny,
    } as unknown as CodeAgentContext;
    const refused = await executor.parkApproval({ id: 'c1', name: 'run_command', input: { command: 'rm -rf node_modules' } }, ctx, 'run_command', 'Needs approval');
    expect(refused).toMatchObject({ isError: true });
    expect(refused?.content).toMatch(/blocked by hook/);

    const allow = await trusted({ PermissionRequest: [{ command: `echo '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}'` }] });
    const asking = { ...ctx, userHooks: allow, runId: 'run-perm-allow', approvalTimeoutMs: 30 } as CodeAgentContext;
    const parked = await executor.parkApproval({ id: 'c2', name: 'run_command', input: { command: 'ls' } }, asking, 'run_command', 'Needs approval');
    expect(parked).toMatchObject({ refused: 'unanswered' });
  });
});
